import type { Client } from "pg";
import { currentRole } from "../auth/caller";
import { planStillIncludes } from "../billing/runtime";
import { forTenant } from "../db/tenant";
import { resolveTenantConfig } from "../tenant/config";
import type { SalesReportParams } from "./params";
import { emptyTotals, mergeTotals, type Sums, type Totals } from "./totals";

// The database work of each step of generate_sales_report. Every function runs
// in ONE transaction through the tenant router (forTenant), and every one gives
// the same result if it runs twice, because the Workflow retries a step whose
// result it never saved (for example, the database committed but the answer was
// lost on the way back).

// Orders per page. Postgres does the adding, so a step stays well inside the
// 10 ms of CPU a step gets on the Workers Free plan.
export const PAGE_SIZE = 300;
// The saved report lists this many products and customers, best first.
export const TOP = 50;

// A problem that would be the same on every retry, so the run stops at once.
export class StopRun extends Error {
  constructor(
    readonly status: "refused" | "failed",
    message: string,
  ) {
    super(message);
  }
}

// The company's database comes from the tenants table, never from the params.
async function inTenant<T>(orgId: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const config = await resolveTenantConfig(orgId);
  return forTenant({ orgId, databaseBinding: config.databaseBinding }, fn);
}

// Step 20: before each page, the save and the publish: is the company still on
// a plan with reports? A cancellation while the run is queued or waiting for an
// approval stops it here, instead of finishing on a plan it no longer has.
async function requirePlanWithReports(orgId: string): Promise<void> {
  const config = await resolveTenantConfig(orgId);
  if (!(await planStillIncludes(orgId, config.tier, "reports"))) {
    throw new StopRun("refused", "The company's plan no longer includes reports (its subscription ended), so this report was stopped. Upgrade the plan and start it again.");
  }
}

// Step "start-run".
// Safe to repeat: it only sets values, and COALESCE keeps the first
// max_order_id, so a retry pages through exactly the same orders.
export async function startRun({ envelope, reportId, year }: SalesReportParams): Promise<{ maxOrderId: number }> {
  const { orgId, userId } = envelope;
  // The user may have been removed since they asked for the report.
  const stillMember = (await currentRole(userId, orgId)) !== null;

  const result = await inTenant(orgId, async (client) => {
    const found = await client.query<{ started_by: string; year: number }>(
      "SELECT started_by, year FROM reports WHERE org_id = $1 AND report_id = $2 FOR UPDATE",
      [orgId, reportId],
    );
    const run = found.rows[0];
    // RLS hides other companies' rows, so another company's report ID ends here.
    if (!run || run.started_by !== userId || run.year !== year) return null;
    if (!stillMember) return "refused" as const;
    const updated = await client.query<{ max_order_id: number }>(
      `UPDATE reports
          SET status = 'running',
              current_step = 'start-run',
              max_order_id = COALESCE(max_order_id, (SELECT COALESCE(max(order_id), 0) FROM orders WHERE org_id = $1))
        WHERE org_id = $1 AND report_id = $2 AND status IN ('queued', 'running')
        RETURNING max_order_id`,
      [orgId, reportId],
    );
    // No row updated: the run was cancelled (tasks/cancel, step 14) before it began.
    if (!updated.rows[0]) return "cancelled" as const;
    return { maxOrderId: updated.rows[0].max_order_id };
  });

  if (result === null) throw new StopRun("failed", "There is no report with this ID for this user and company.");
  if (result === "cancelled") throw new StopRun("refused", "This report was cancelled.");
  if (result === "refused") throw new StopRun("refused", "The user who started this report is no longer a member of the company.");
  return result;
}

export type Page = { orders: number; lastOrderId: number; totals: Totals };

// Step "read-page-N": the totals of the next PAGE_SIZE orders of the year after
// order number `afterOrderId`.
// Safe to repeat: it reads a fixed range (after the last page, up to
// maxOrderId) and writes only the progress label.
export async function readPage(
  { envelope, reportId, year }: SalesReportParams,
  pageNo: number,
  afterOrderId: number,
  maxOrderId: number,
  pageSize = PAGE_SIZE,
): Promise<Page> {
  const { orgId } = envelope;
  await requirePlanWithReports(orgId);
  return inTenant(orgId, async (client) => {
    await client.query("UPDATE reports SET current_step = $3 WHERE org_id = $1 AND report_id = $2", [orgId, reportId, `read-page-${pageNo}`]);

    const ids = await client.query<{ order_id: number }>(
      `SELECT order_id FROM orders
        WHERE org_id = $1 AND order_date BETWEEN make_date($2, 1, 1) AND make_date($2, 12, 31)
          AND order_id > $3 AND order_id <= $4
        ORDER BY order_id
        LIMIT $5`,
      [orgId, year, afterOrderId, maxOrderId, pageSize],
    );
    const orderIds = ids.rows.map((r) => r.order_id);
    const totals = emptyTotals();
    if (orderIds.length === 0) return { orders: 0, lastOrderId: afterOrderId, totals };

    // One query, four groupings: by month, by product, by customer, and overall.
    const sums = await client.query<{
      month: string | null;
      product_id: number | null;
      customer_id: number | null;
      orders: number;
      units: number;
      cents: string;
    }>(
      `WITH lines AS (
         SELECT o.order_id, o.customer_id, to_char(o.order_date, 'YYYY-MM') AS month,
                i.product_id, i.quantity, round(i.quantity * i.unit_price * 100)::bigint AS cents
           FROM orders o
           JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE o.org_id = $1 AND o.order_id = ANY($2::int[])
       )
       SELECT month, product_id, customer_id,
              count(DISTINCT order_id)::int AS orders, sum(quantity)::int AS units, sum(cents)::bigint AS cents
         FROM lines
        GROUP BY GROUPING SETS ((month), (product_id), (customer_id), ())`,
      [orgId, orderIds],
    );
    for (const row of sums.rows) {
      const value: Sums = [row.orders, row.units, Number(row.cents)];
      if (row.month !== null) totals.months[row.month] = value;
      else if (row.product_id !== null) totals.products[row.product_id] = value;
      else if (row.customer_id !== null) totals.customers[row.customer_id] = value;
      else totals.all = value;
    }
    return { orders: orderIds.length, lastOrderId: orderIds.at(-1)!, totals };
  });
}

type Line = { orders: number; units: number; revenue: number };
export type SalesReport = {
  year: number;
  totals: Line;
  months: (Line & { month: string })[];
  top_products: (Line & { product_id: number; product: string })[];
  top_customers: (Line & { customer_id: number; customer: string })[];
  products_sold: number;
  customers_served: number;
};

const line = ([orders, units, cents]: Sums): Line => ({ orders, units, revenue: cents / 100 });

const best = (group: Record<string, Sums>): [number, Sums][] =>
  Object.entries(group)
    .map(([id, sums]): [number, Sums] => [Number(id), sums])
    .sort((a, b) => b[1][2] - a[1][2] || a[0] - b[0])
    .slice(0, TOP);

// Step "save-report": adds the pages together and writes the finished report on
// the run's own row.
// Safe to repeat: it UPDATEs the one row for this run (never inserts a second
// report), with values computed only from the saved page results.
export async function saveReport({ envelope, reportId, year }: SalesReportParams, pages: Totals[]): Promise<Line> {
  const { orgId } = envelope;
  await requirePlanWithReports(orgId);
  const all = mergeTotals(pages);
  const products = best(all.products);
  const customers = best(all.customers);

  await inTenant(orgId, async (client) => {
    const names = async (table: "products" | "customers", key: "product_id" | "customer_id", ids: number[]) => {
      const found = await client.query<{ id: number; name: string }>(
        `SELECT ${key} AS id, name FROM ${table} WHERE org_id = $1 AND ${key} = ANY($2::int[])`,
        [orgId, ids],
      );
      return new Map(found.rows.map((r) => [r.id, r.name]));
    };
    const productNames = await names("products", "product_id", products.map(([id]) => id));
    const customerNames = await names("customers", "customer_id", customers.map(([id]) => id));

    const report: SalesReport = {
      year,
      totals: line(all.all),
      months: Object.entries(all.months)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, sums]) => ({ month, ...line(sums) })),
      top_products: products.map(([id, sums]) => ({ product_id: id, product: productNames.get(id) ?? "(unknown)", ...line(sums) })),
      top_customers: customers.map(([id, sums]) => ({ customer_id: id, customer: customerNames.get(id) ?? "(unknown)", ...line(sums) })),
      products_sold: Object.keys(all.products).length,
      customers_served: Object.keys(all.customers).length,
    };
    await client.query(
      `UPDATE reports
          SET status = 'awaiting_approval', current_step = 'wait-for-approval', report = $3, error = NULL,
              finished_at = COALESCE(finished_at, now())
        WHERE org_id = $1 AND report_id = $2 AND status IN ('running', 'awaiting_approval')`,
      [orgId, reportId, JSON.stringify(report)],
    );
  });
  // Only the headline goes back into the Workflow's history; the report lives in Neon.
  return line(all.all);
}

// Step "publish": the one consequential action, so the rights are checked NOW,
// in the database, not as they were when the run started or when the approval
// was sent (days can pass in between).
// Safe to repeat: a report that is already published is left exactly as it is.
export async function publishReport({ envelope, reportId }: SalesReportParams, approverId: string): Promise<void> {
  const { orgId, userId: starterId } = envelope;
  await requirePlanWithReports(orgId);
  const approverRole = await currentRole(approverId, orgId);
  const starterRole = await currentRole(starterId, orgId);

  await inTenant(orgId, async (client) => {
    const found = await client.query<{ status: string }>("SELECT status FROM reports WHERE org_id = $1 AND report_id = $2 FOR UPDATE", [orgId, reportId]);
    const status = found.rows[0]?.status;
    if (status === "published") return;
    if (status !== "awaiting_approval") throw new StopRun("failed", "This report is not waiting for approval.");
    if (approverRole !== "admin") {
      throw new StopRun("refused", "Not published: the person who approved it is no longer an admin of the company. Ask a current admin and start the report again.");
    }
    if (starterRole === null) {
      throw new StopRun("refused", "Not published: the person who started it is no longer a member of the company.");
    }
    await client.query(
      `UPDATE reports SET status = 'published', current_step = 'publish', approved_by = $3, published_at = now()
        WHERE org_id = $1 AND report_id = $2`,
      [orgId, reportId, approverId],
    );
  });
}

// Step "approval-expired": nobody approved in time. The report stays built and
// readable, but is never published by this run.
// Safe to repeat: it sets the same values, only on a run still waiting.
export async function expireApproval({ envelope, reportId }: SalesReportParams): Promise<void> {
  const { orgId } = envelope;
  await inTenant(orgId, (client) =>
    client.query(
      `UPDATE reports SET status = 'ready', current_step = 'approval-expired', error = $3
        WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'`,
      [orgId, reportId, "Nobody approved it within 7 days, so it was not published. Start the report again to publish it."],
    ),
  );
}

// Step "mark-failed": records why a run stopped, so a status check can say so.
// Safe to repeat: it sets the same values, and never overwrites a published report.
export async function markStopped({ envelope, reportId }: SalesReportParams, status: "refused" | "failed", reason: string): Promise<void> {
  const { orgId } = envelope;
  await inTenant(orgId, (client) =>
    client.query(
      `UPDATE reports SET status = $3, error = $4, finished_at = COALESCE(finished_at, now())
        WHERE org_id = $1 AND report_id = $2 AND status IN ('queued', 'running', 'awaiting_approval')`,
      [orgId, reportId, status, reason],
    ),
  );
}
