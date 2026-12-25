import type { Client } from "pg";
import { forTenant, type TenantScope } from "../db/tenant";
import type { EventEnvelope } from "../events/definitions";
import { eventsAfter } from "../events/outbox";
import { LIST_ORDERS_SQL } from "./orders";
import { QUESTIONS } from "./questions";
import { SUMMARY_SQL, TOTALS_SQL } from "./summary";
import { MAX_PANEL_ROWS, PANELS, type DashboardOutput, type DashboardPanel, type PanelName, type PeriodPreset } from "./dashboard-schema";

// show_sales_dashboard: one fixed query (or two, for a comparison) per panel.
//
// Every panel reuses a statement that already answers another tool, so a
// number on the dashboard is counted exactly like the same number in
// get_sales_summary, answer_business_question, list_orders or
// list_recent_events. The only new statement is RUNNING_JOBS_SQL.
//
// All the panels of one call run in ONE forTenant transaction: one company,
// set once, row-level security on every table (ARCHITECTURE.md R1). The
// model only chooses panel names from PANELS; it never sends SQL, a column or
// a company.

export type Period = { from: string | null; to: string | null };
export type DashboardRequest = {
  period: Period;
  previous: { from: string; to: string } | null;
  panels: PanelName[];
  currency: string;
  // An order total that needs attention (company_settings.sales_threshold); 0 = off.
  salesThreshold: number;
};

// The company's imports and reports that aren't done yet: queued or running
// imports, and reports still being built or waiting for an admin. $1 org_id,
// $2 how many. Every row names its company, and RLS checks it again.
export const RUNNING_JOBS_SQL = `
SELECT * FROM (
  SELECT 'import'::text AS type, i.import_id::text AS id, i.status, i.created_at,
         i.total_rows,
         (SELECT count(*) FROM import_rows r WHERE r.org_id = i.org_id AND r.import_id = i.import_id)::int AS rows_done,
         NULL::int AS year, NULL::text AS current_step
  FROM imports i
  WHERE i.org_id = $1 AND i.status IN ('queued', 'running')
  UNION ALL
  SELECT 'report'::text, r.report_id::text, r.status, r.created_at,
         NULL::int, NULL::int, r.year, r.current_step
  FROM reports r
  WHERE r.org_id = $1 AND r.status IN ('queued', 'running', 'ready', 'awaiting_approval')
) jobs
ORDER BY created_at DESC
LIMIT $2`;

// Where the newest N events start (seq is one counter for every company, so
// "the last N" is everything after the company's Nth newest seq). The same
// statement list_recent_events uses with no cursor.
export const NEWEST_EVENTS_START_SQL = `
SELECT min(seq)::text AS seq FROM (
  SELECT seq FROM event_outbox WHERE org_id = $1 ORDER BY seq DESC LIMIT $2
) newest`;

const TOP = 8; // rows in a ranked chart
const TABLE_ROWS = 10; // rows in a table panel
const LIST_ROWS = 8; // jobs or events
const ALL = 1000; // the previous period: enough to find every product or customer shown

type Row = Record<string, string | number | null>;
type Totals = { orders: number; revenue: number; average_order_value: number | null };

// The four parameters every PARAMS-based statement takes (src/sales/questions.ts).
const args = (orgId: string, p: Period, limit: number) => [orgId, p.from, p.to, limit];

async function rows<T = Row>(client: Client, sql: string, params: unknown[]): Promise<T[]> {
  return (await client.query(sql, params)).rows as T[];
}

const panel = (name: PanelName, data: DashboardPanel["data"], truncated = false): DashboardPanel => ({
  panel: name,
  title: PANELS[name].title,
  truncated,
  data,
});

const JOB_STATUS: Record<string, string> = {
  queued: "Waiting to start",
  running: "Running",
  ready: "Built",
  awaiting_approval: "Waiting for approval",
};

// One panel. Each case runs only its own fixed statement(s).
async function buildPanel(client: Client, orgId: string, name: PanelName, req: DashboardRequest): Promise<DashboardPanel> {
  const { period, previous } = req;
  switch (name) {
    case "kpis": {
      const [now] = await rows<Totals>(client, TOTALS_SQL, args(orgId, period, 1));
      const [then] = previous ? await rows<Totals>(client, TOTALS_SQL, args(orgId, previous, 1)) : [];
      return panel(name, {
        kind: "kpis",
        items: [
          { label: "Revenue", value: now?.revenue ?? 0, previous: then ? then.revenue : null, format: "amount" },
          { label: "Orders", value: now?.orders ?? 0, previous: then ? then.orders : null, format: "count" },
          { label: "Average order", value: now?.average_order_value ?? null, previous: then ? then.average_order_value : null, format: "amount" },
        ],
      });
    }

    case "revenue_trend": {
      const found = await rows(client, SUMMARY_SQL.month, args(orgId, period, MAX_PANEL_ROWS));
      const total = Number(found[0]?.total_groups ?? 0);
      return panel(
        name,
        {
          kind: "chart",
          variant: "columns",
          rows: found.map((r) => ({ key: String(r.month), label: String(r.month), detail: null, value: Number(r.revenue), previous: null })),
        },
        total > found.length,
      );
    }

    case "top_products":
    case "top_customers": {
      const by = name === "top_products" ? "product" : "customer";
      const id = `${by}_id`;
      const found = await rows(client, SUMMARY_SQL[by], args(orgId, period, TOP));
      // The same statement for the period before, wide enough to find each one.
      const before = previous ? await rows(client, SUMMARY_SQL[by], args(orgId, previous, ALL)) : null;
      const beforeById = new Map((before ?? []).map((r) => [r[id], Number(r.revenue)]));
      const complete = before !== null && Number(before[0]?.total_groups ?? 0) <= ALL;
      return panel(
        name,
        {
          kind: "chart",
          variant: "ranked",
          rows: found.map((r) => ({
            key: String(r[id]),
            label: String(r[by]),
            detail: String(by === "product" ? r.category : r.city),
            value: Number(r.revenue),
            // Not in the period before at all = sold nothing then (when the list was complete).
            previous: before === null ? null : (beforeById.get(r[id]) ?? (complete ? 0 : null)),
          })),
        },
        Number(found[0]?.total_groups ?? 0) > found.length,
      );
    }

    case "revenue_by_category":
    case "revenue_by_city": {
      const q = name === "revenue_by_category" ? QUESTIONS.revenue_by_category : QUESTIONS.revenue_by_city;
      const found = await rows(client, q.sql, args(orgId, period, MAX_PANEL_ROWS));
      const shown = found.slice(0, MAX_PANEL_ROWS);
      return panel(
        name,
        {
          kind: "chart",
          variant: "ranked",
          rows: shown.map((r) => {
            const label = String(name === "revenue_by_category" ? r.category : r.city);
            return {
              key: label,
              label,
              detail: name === "revenue_by_city" ? `${r.customers} customers` : null,
              value: Number(r.revenue),
              previous: null,
            };
          }),
        },
        found.length > shown.length,
      );
    }

    case "slow_movers": {
      const found = await rows(client, QUESTIONS.slow_moving_products.sql, args(orgId, period, TABLE_ROWS));
      return panel(name, {
        kind: "table",
        highlight_at: null,
        columns: [
          { key: "product", header: "Product", format: "text" },
          { key: "category", header: "Category", format: "text" },
          { key: "units", header: "Units", format: "count" },
          { key: "revenue", header: "Revenue", format: "amount" },
        ],
        rows: found,
      });
    }

    case "inactive_customers": {
      const found = await rows(client, QUESTIONS.inactive_customers.sql, args(orgId, period, TABLE_ROWS));
      return panel(name, {
        kind: "table",
        highlight_at: null,
        columns: [
          { key: "customer", header: "Customer", format: "text" },
          { key: "city", header: "City", format: "text" },
          { key: "last_order", header: "Last order", format: "date" },
        ],
        rows: found.map(({ customer, city, last_order }) => ({ customer, city, last_order })),
      });
    }

    case "largest_orders": {
      const found = await rows(client, QUESTIONS.largest_orders.sql, args(orgId, period, TABLE_ROWS));
      return panel(name, {
        kind: "table",
        highlight_at: req.salesThreshold > 0 ? req.salesThreshold : null,
        columns: [
          { key: "order_id", header: "Order", format: "id" },
          { key: "order_date", header: "Date", format: "date" },
          { key: "customer", header: "Customer", format: "text" },
          { key: "lines", header: "Products", format: "count" },
          { key: "total", header: "Total", format: "amount" },
        ],
        rows: found,
      });
    }

    case "recent_orders": {
      // list_orders' own statement, first page only, one extra row to know if there is more.
      const found = await rows(client, LIST_ORDERS_SQL, [orgId, period.from, period.to, null, null, null, null, TABLE_ROWS + 1]);
      const shown = found.slice(0, TABLE_ROWS);
      return panel(
        name,
        {
          kind: "table",
          highlight_at: null,
          columns: [
            { key: "order_date", header: "Date", format: "date" },
            { key: "order_id", header: "Order", format: "id" },
            { key: "customer", header: "Customer", format: "text" },
            { key: "city", header: "City", format: "text" },
            { key: "total", header: "Total", format: "amount" },
          ],
          rows: shown.map(({ order_date, order_id, customer, city, total }) => ({ order_date, order_id, customer, city, total })),
        },
        found.length > shown.length,
      );
    }

    case "running_jobs": {
      type Job = { type: "import" | "report"; id: string; status: string; total_rows: number | null; rows_done: number | null; year: number | null; current_step: string | null };
      const found = await rows<Job>(client, RUNNING_JOBS_SQL, [orgId, LIST_ROWS + 1]);
      const shown = found.slice(0, LIST_ROWS);
      return panel(
        name,
        {
          kind: "jobs",
          items: shown.map((j) => ({
            id: j.id,
            type: j.type,
            status: JOB_STATUS[j.status] ?? j.status,
            title: j.type === "import" ? "Order import" : `${j.year} sales report`,
            detail:
              j.type === "import"
                ? `${j.rows_done ?? 0} of ${j.total_rows ?? 0} rows done`
                : j.status === "awaiting_approval"
                  ? "An admin must approve it before it is published."
                  : j.current_step,
          })),
        },
        found.length > shown.length,
      );
    }

    case "recent_events": {
      const [start] = await rows<{ seq: string | null }>(client, NEWEST_EVENTS_START_SQL, [orgId, LIST_ROWS]);
      const after = start?.seq ? BigInt(start.seq) - 1n : 0n;
      const page = await eventsAfter(client, orgId, after, null, LIST_ROWS);
      return panel(name, {
        kind: "events",
        // Newest first on a dashboard.
        items: page.events.reverse().map((e) => ({ id: e.eventId, type: e.name, at: e.timestamp, summary: describeEvent(e) })),
      });
    }
  }
}

// eventsAfter already checked each event against its schema.
function describeEvent(e: EventEnvelope): string {
  return e.name === "order.created"
    ? `New order ${e.data.order_id} from ${e.data.customer_name}, ${e.data.total.toFixed(2)} ${e.data.currency}`
    : `${e.data.month} sales reached ${e.data.total.toFixed(2)} ${e.data.currency} (target ${e.data.threshold.toFixed(2)})`;
}

// Every requested panel, in the order the model asked for, in one transaction.
export async function buildDashboard(tenant: TenantScope, req: DashboardRequest): Promise<DashboardOutput> {
  const panels = await forTenant(tenant, async (client) => {
    const out: DashboardPanel[] = [];
    // One after another: a pg client runs one statement at a time anyway.
    for (const name of req.panels) out.push(await buildPanel(client, tenant.orgId, name, req));
    return out;
  });
  return { period: req.period, previous_period: req.previous, currency: req.currency, panels };
}

// ---- Dates ------------------------------------------------------------------

const day = (d: Date) => d.toISOString().slice(0, 10);
const DAY_MS = 86_400_000;

// No dates given: the last full calendar month (UTC), as DESIGN.md says.
export function lastFullMonth(today: Date = new Date()): { from: string; to: string } {
  const firstThisMonth = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1);
  const lastPrev = new Date(firstThisMonth - DAY_MS);
  return { from: day(new Date(Date.UTC(lastPrev.getUTCFullYear(), lastPrev.getUTCMonth(), 1))), to: day(lastPrev) };
}

// The period just before, of the same length: 1 to 31 Dec -> 31 days ending 30 Nov.
// A whole number of calendar months compares with the same number of months
// before (a quarter with the quarter before), so months of different lengths
// still line up.
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const f = new Date(`${from}T00:00:00Z`);
  const t = new Date(`${to}T00:00:00Z`);
  const nextAfterTo = new Date(t.getTime() + DAY_MS);
  const wholeMonths = f.getUTCDate() === 1 && nextAfterTo.getUTCDate() === 1;
  // Month to date (1 to 17 Dec): the same days of the month before (1 to 17
  // Nov), which is what "this month against last month" means. Found in the
  // ChatGPT eval: counting back 17 days compared Dec 1-17 with Nov 14-30.
  if (!wholeMonths && f.getUTCDate() === 1 && f.getUTCMonth() === t.getUTCMonth() && f.getUTCFullYear() === t.getUTCFullYear()) {
    return { from: day(shiftMonths(f, -1)), to: day(shiftMonths(t, -1)) };
  }
  if (wholeMonths) {
    const months = (nextAfterTo.getUTCFullYear() - f.getUTCFullYear()) * 12 + (nextAfterTo.getUTCMonth() - f.getUTCMonth());
    const start = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() - months, 1));
    return { from: day(start), to: day(new Date(f.getTime() - DAY_MS)) };
  }
  const length = Math.round((t.getTime() - f.getTime()) / DAY_MS) + 1;
  const end = new Date(f.getTime() - DAY_MS);
  return { from: day(new Date(end.getTime() - (length - 1) * DAY_MS)), to: day(end) };
}

// The same day n months away, kept inside the month (31 Mar - 1 month = 28 Feb).
function shiftMonths(d: Date, n: number): Date {
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d.getUTCDate(), lastDay)));
}

// Step 19: named periods, so the model never works out dates or fiscal
// quarters itself (the ChatGPT eval: one tool call instead of a settings call
// plus date arithmetic). "this_*" runs to today; "last_*" is the whole
// period before. Quarters and years follow the company's fiscal year.

export function resolvePreset(preset: PeriodPreset, fiscalStartMonth: number, today: Date = new Date()): { from: string; to: string } {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth(); // 0-11
  const start = fiscalStartMonth - 1; // 0-11
  const monthStart = (year: number, month: number) => new Date(Date.UTC(year, month, 1));
  const endBefore = (d: Date) => new Date(d.getTime() - DAY_MS);
  const todayDay = new Date(Date.UTC(y, m, today.getUTCDate()));

  // The first month of the current fiscal quarter and year.
  const sinceYearStart = (m - start + 12) % 12;
  const yearStart = monthStart(y, m - sinceYearStart);
  const quarterStart = monthStart(y, m - (sinceYearStart % 3));
  const thisMonth = monthStart(y, m);

  switch (preset) {
    case "this_month":
      return { from: day(thisMonth), to: day(todayDay) };
    case "last_month":
      return { from: day(monthStart(y, m - 1)), to: day(endBefore(thisMonth)) };
    case "this_quarter":
      return { from: day(quarterStart), to: day(todayDay) };
    case "last_quarter":
      return { from: day(shiftMonths(quarterStart, -3)), to: day(endBefore(quarterStart)) };
    case "this_year":
      return { from: day(yearStart), to: day(todayDay) };
    case "last_year":
      return { from: day(shiftMonths(yearStart, -12)), to: day(endBefore(yearStart)) };
  }
}

// What the period before a named one is: the whole period before for "last_*",
// and the same stretch of the period before for "this_*" (1-17 Dec -> 1-17 Nov).
export function previousOfPreset(preset: PeriodPreset, period: { from: string; to: string }): { from: string; to: string } {
  const months = preset.endsWith("month") ? 1 : preset.endsWith("quarter") ? 3 : 12;
  const f = new Date(`${period.from}T00:00:00Z`);
  const t = new Date(`${period.to}T00:00:00Z`);
  if (preset.startsWith("last_")) return { from: day(shiftMonths(f, -months)), to: day(new Date(f.getTime() - DAY_MS)) };
  return { from: day(shiftMonths(f, -months)), to: day(shiftMonths(t, -months)) };
}
