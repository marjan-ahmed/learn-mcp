import { env, type WorkflowStep } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { companyUsage, type CompanyUsage } from "../src/billing/usage";
import { forTenant } from "../src/db/tenant";
import { handleImportQueue } from "../src/imports/consumer";
import type { ImportBatch } from "../src/imports/message";
import type { SalesReportParams } from "../src/reports/params";
import { runSalesReport } from "../src/reports/workflow";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteCompanies, grantPlan, requireDatabase, seedFromDemo, withOwner } from "./neon";

// Step 20, prompt 5: the two limits that must hold under pressure.
//   1. Twenty tool calls at once can't go past the usage limit, because the
//      company's Durable Object counts them one at a time.
//   2. A cancellation while a report or an import is queued stops the work at
//      its next run-time check, instead of finishing on a plan the company
//      no longer has.
// The other four billing guarantees (a member can't upgrade, a webhook can't
// change another company, a repeated event counts once, an older event can't
// undo a newer one) are in test/billing.test.ts.

let squeezed: TestUser; // Free, 10 calls left
let paying: TestUser; // Team, with the demo data: its work is the one that gets cancelled

beforeAll(async () => {
  requireDatabase();
  squeezed = await createTestUser("admin", undefined, "free");
  paying = await createTestUser("admin"); // Team
  await deleteCompanies([paying.orgId]);
  await seedFromDemo(paying.orgId);
  // deleteCompanies also removed the plan createTestUser had granted, so give
  // it back, or every "still in place" test below would really run on Free.
  await grantPlan(paying.orgId, "team");
}, 120_000);

afterAll(async () => {
  await deleteCompanies([squeezed.orgId, paying.orgId]);
}, 120_000);

describe("twenty calls at once", () => {
  it("can't go past the monthly limit: ten get through, ten are refused, and the count stops at the limit", async () => {
    const limits = { calls: 200, reports: 0, importRows: 0 };
    const counter = companyUsage({ orgId: squeezed.orgId });
    // 190 of 200 already used this month.
    await runInDurableObject(counter, (o: CompanyUsage) => o.spend({ calls: 190 }, limits));

    useToken(squeezed.token);
    // list_my_companies needs no database, so only the counter decides.
    const results = await Promise.all(Array.from({ length: 20 }, () => callTool("list_my_companies", {})));
    const ok = results.filter((r) => !r.isError);
    const refused = results.filter((r) => r.isError);
    expect(ok).toHaveLength(10);
    expect(refused).toHaveLength(10);
    for (const r of refused) expect(r.content[0]!.text).toMatch(/used all 200 tool calls its Free plan includes/);

    // The count stopped exactly at the limit: refused calls are not counted.
    const usage = await runInDurableObject(counter, (o: CompanyUsage) => o.peek().usage);
    expect(usage.calls).toBe(200);
  }, 120_000);
});

// --- a cancellation while work is queued ------------------------------------

// What Stripe's customer.subscription.deleted does to the company: its
// subscription is over, so it is back on Free.
async function cancelSubscription(orgId: string): Promise<void> {
  await withOwner((o) => o.query("UPDATE company_plans SET status = 'canceled', updated_at = now() WHERE org_id = $1", [orgId]));
}
async function resubscribe(orgId: string): Promise<void> {
  await withOwner((o) => o.query("UPDATE company_plans SET status = 'active', updated_at = now() WHERE org_id = $1", [orgId]));
}

describe("a cancellation while an import is queued", () => {
  const QUEUE = "learn-mcp-step-20-order-imports";

  async function queuedImport(): Promise<{ importId: string; message: ImportBatch }> {
    const importId = crypto.randomUUID();
    await forTenant(paying, (c) =>
      c.query(
        `INSERT INTO imports (org_id, import_id, started_by, request_id, total_rows, total_orders, total_batches)
         VALUES ($1, $2, $3, 'billing-limits-test', 1, 1, 1)`,
        [paying.orgId, importId, paying.userId],
      ),
    );
    const message: ImportBatch = {
      v: 1,
      envelope: { orgId: paying.orgId, userId: paying.userId, requestId: "billing-limits-test" },
      importId,
      batchNo: 1,
      orders: [{ ref: "C-1", rows: [{ rowNo: 2, orderDate: "2026-11-02", customerId: "1", productId: "1", quantity: "1" }] }],
    };
    return { importId, message };
  }

  async function deliver(message: ImportBatch): Promise<{ acked: boolean; retried: boolean }> {
    let acked = false;
    let retried = false;
    const msg = { id: "m-1", timestamp: new Date(), body: message, attempts: 1, ack: () => (acked = true), retry: () => (retried = true) };
    await handleImportQueue({ queue: QUEUE, messages: [msg], ackAll: () => msg.ack(), retryAll: () => msg.retry() } as unknown as MessageBatch<unknown>);
    return { acked, retried };
  }

  const state = (importId: string) =>
    forTenant(paying, async (c) => {
      const imp = await c.query<{ status: string; refused_reason: string | null }>("SELECT status, refused_reason FROM imports WHERE org_id = $1 AND import_id = $2", [paying.orgId, importId]);
      const orders = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND import_id = $2", [paying.orgId, importId]);
      return { ...imp.rows[0]!, orders: orders.rows[0]!.n };
    });

  it("stops at the next message and writes no order, and says why", async () => {
    const { importId, message } = await queuedImport();
    await cancelSubscription(paying.orgId);
    try {
      // Acked, not retried: a retry would be refused the same way.
      expect(await deliver(message)).toEqual({ acked: true, retried: false });
      const s = await state(importId);
      expect(s.status).toBe("refused");
      expect(s.refused_reason).toMatch(/plan no longer includes imports \(its subscription ended\)/);
      expect(s.orders).toBe(0);
    } finally {
      await resubscribe(paying.orgId);
    }
  }, 120_000);

  it("finishes the same import when the plan is still in place", async () => {
    const { importId, message } = await queuedImport();
    expect(await deliver(message)).toEqual({ acked: true, retried: false });
    const s = await state(importId);
    expect(s.status).toBe("finished");
    expect(s.orders).toBe(1);
  }, 120_000);
});

describe("a cancellation while a report is running", () => {
  // A stand-in for WorkflowStep (as in test/sales-report.test.ts), with a hook
  // that runs after a named step, to cancel at exactly that moment.
  function fakeStep(after: { step: string; run: () => Promise<void> }, approve?: () => Promise<string>): WorkflowStep {
    return {
      waitForEvent: async () => {
        if (!approve) throw new Error("timed out");
        return { payload: { approverId: await approve() } };
      },
      do: async (name: string, _config: unknown, work: () => Promise<unknown>) => {
        const result = await work();
        if (name === after.step) await after.run();
        return result === undefined ? result : structuredClone(result);
      },
    } as unknown as WorkflowStep;
  }

  async function newRun(): Promise<SalesReportParams> {
    const year = await forTenant(paying, async (c) => {
      const found = await c.query<{ year: number }>("SELECT extract(year FROM order_date)::int AS year FROM orders WHERE org_id = $1 GROUP BY 1 ORDER BY count(*) DESC LIMIT 1", [paying.orgId]);
      return found.rows[0]!.year;
    });
    const reportId = crypto.randomUUID();
    await forTenant(paying, (c) =>
      c.query("INSERT INTO reports (org_id, report_id, started_by, request_id, year) VALUES ($1, $2, $3, 'billing-limits-test', $4)", [paying.orgId, reportId, paying.userId, year]),
    );
    return { envelope: { orgId: paying.orgId, userId: paying.userId, requestId: "billing-limits-test" }, reportId, year };
  }

  const rowOf = (reportId: string) =>
    forTenant(paying, async (c) => {
      const found = await c.query<{ status: string; error: string | null; report: unknown }>("SELECT status, error, report FROM reports WHERE org_id = $1 AND report_id = $2", [paying.orgId, reportId]);
      return found.rows[0]!;
    });

  it("stops before the next page, marks the report refused and saves no totals", async () => {
    const params = await newRun();
    const cancelAfterStart = { step: "start-run", run: () => cancelSubscription(paying.orgId) };
    try {
      await expect(runSalesReport(params, fakeStep(cancelAfterStart), 150)).rejects.toThrow(/plan no longer includes reports/);
      const row = await rowOf(params.reportId);
      // The report is stopped, with nothing saved. (Its status is "refused" in the real
      // Workflows engine, which keeps the StopRun name; this stand-in step loses it.)
      expect(row.status).toMatch(/^(refused|failed)$/);
      expect(row.report).toBeNull();
    } finally {
      await resubscribe(paying.orgId);
    }
  }, 120_000);

  it("does not publish a report that was waiting for approval when the company cancelled", async () => {
    const params = await newRun();
    // Approval comes in, but the subscription ended while the run was waiting.
    const approveAfterCancel = async () => {
      await cancelSubscription(paying.orgId);
      return paying.userId;
    };
    try {
      await expect(runSalesReport(params, fakeStep({ step: "none", run: async () => {} }, approveAfterCancel), 500)).rejects.toThrow(/plan no longer includes reports/);
      const row = await rowOf(params.reportId);
      expect(row.status).toMatch(/^(refused|failed)$/);
      expect(row.status).not.toBe("published");
    } finally {
      await resubscribe(paying.orgId);
    }
  }, 120_000);

  it("publishes the same report when the plan is still in place", async () => {
    const params = await newRun();
    await runSalesReport(params, fakeStep({ step: "none", run: async () => {} }, async () => paying.userId), 500);
    expect((await rowOf(params.reportId)).status).toBe("published");
  }, 120_000);
});

// `env` is imported so the Worker's bindings are loaded before the first test.
void env;
