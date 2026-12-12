import { introspectWorkflowInstance } from "cloudflare:test";
import { env, type WorkflowStep } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import type { SalesReportParams } from "../src/reports/params";
import type { SalesReport } from "../src/reports/steps";
import { runSalesReport } from "../src/reports/workflow";
import { createTestUser, removeMember, setRole, type TestUser } from "./auth";
import { deleteCompanies, requireDatabase, seedFromDemo, seedProbe } from "./neon";

// generate_sales_report (src/reports) against the Neon step-15 branch.
//
// The body is run with a step object of the test's own, so it can run EVERY
// step twice (what a retry after a lost answer looks like) or replay saved
// results (what happens after a crash). One test runs a real instance.
//
//   A = a copy of the demo data, B = the probe company.

let A: TestUser;
let B: TestUser;

beforeAll(async () => {
  requireDatabase();
  A = await createTestUser("admin");
  B = await createTestUser("admin");
  await deleteCompanies([A.orgId, B.orgId]);
  await seedFromDemo(A.orgId);
  await seedProbe(B.orgId);
}, 120_000);

afterAll(async () => {
  await deleteCompanies([A.orgId, B.orgId]);
}, 120_000);

// A year the demo data has orders in.
async function busiestYear(orgId: string): Promise<number> {
  return forTenant({ orgId }, async (c) => {
    const found = await c.query<{ year: number }>(
      "SELECT extract(year FROM order_date)::int AS year FROM orders WHERE org_id = $1 GROUP BY 1 ORDER BY count(*) DESC LIMIT 1",
      [orgId],
    );
    return found.rows[0]!.year;
  });
}

// What start_sales_report (prompt 4) will save before it creates the instance.
async function newRun(who: TestUser, year: number): Promise<SalesReportParams> {
  const reportId = crypto.randomUUID();
  await forTenant(who, (c) =>
    c.query("INSERT INTO reports (org_id, report_id, started_by, request_id, year) VALUES ($1, $2, $3, 'report-test', $4)", [
      who.orgId,
      reportId,
      who.userId,
      year,
    ]),
  );
  return { envelope: { orgId: who.orgId, userId: who.userId, requestId: "report-test" }, reportId, year };
}

type Row = { status: string; error: string | null; report: SalesReport | null };
const rowOf = (orgId: string, reportId: string) =>
  forTenant({ orgId }, async (c) => {
    const found = await c.query<Row>("SELECT status, error, report FROM reports WHERE org_id = $1 AND report_id = $2", [orgId, reportId]);
    return found.rows[0];
  });

// A stand-in for WorkflowStep. `times` = how often each step's work runs.
// `approve` plays the wait: it returns the approver's ID (after doing whatever
// should happen while the run waits), or nothing for "nobody approved in time".
function fakeStep(times: number, names: string[] = [], approve?: () => Promise<string>): WorkflowStep {
  return {
    waitForEvent: async (name: string) => {
      names.push(name);
      if (!approve) throw new Error("timed out");
      return { payload: { approverId: await approve() } };
    },
    do: async (name: string, _config: unknown, work: () => Promise<unknown>) => {
      names.push(name);
      let result: unknown;
      for (let i = 0; i < times; i++) result = await work();
      // Workflows saves a step's result as data, so pass a copy.
      return result === undefined ? result : structuredClone(result);
    },
  } as unknown as WorkflowStep;
}

// The year's real totals, counted in one query, to compare the paged report with.
async function expected(orgId: string, year: number) {
  return forTenant({ orgId }, async (c) => {
    const found = await c.query<{ orders: number; units: number; revenue: number }>(
      `SELECT count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units,
              round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
         FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
        WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2`,
      [orgId, year],
    );
    return found.rows[0]!;
  });
}

describe("generate_sales_report", () => {
  it("pages through the year and saves totals that match one big query", async () => {
    const year = await busiestYear(A.orgId);
    const params = await newRun(A, year);
    const names: string[] = [];
    await runSalesReport(params, fakeStep(1, names), 150);

    const row = await rowOf(A.orgId, params.reportId);
    // Nobody approved: built, readable, not published.
    expect(row?.status).toBe("ready");
    expect(row?.error).toMatch(/not published/);
    expect(row?.report?.totals).toEqual(await expected(A.orgId, year));
    const sum = (list: { orders: number }[]) => list.reduce((n, x) => n + x.orders, 0);
    expect(sum(row!.report!.months)).toBe(row!.report!.totals.orders);
    expect(names[0]).toBe("start-run");
    expect(names).toContain("read-page-2");
    expect(names.slice(-3)).toEqual(["save-report", "wait-for-approval", "approval-expired"]);
  });

  it("gives the same report when every step runs twice", async () => {
    const year = await busiestYear(A.orgId);
    const once = await newRun(A, year);
    const twice = await newRun(A, year);
    await runSalesReport(once, fakeStep(1), 150);
    await runSalesReport(twice, fakeStep(2), 150);
    expect((await rowOf(A.orgId, twice.reportId))?.report).toEqual((await rowOf(A.orgId, once.reportId))?.report);
  }, 300_000);

  it("publishes after approval, even when the publish step runs twice", async () => {
    const params = await newRun(A, 2026);
    await runSalesReport(params, fakeStep(2, [], async () => A.userId), 500);
    expect((await rowOf(A.orgId, params.reportId))?.status).toBe("published");
  }, 300_000);

  it("does not publish when the approver is demoted between approving and publishing", async () => {
    const approver = await createTestUser("admin", A.orgId);
    const params = await newRun(A, 2026);
    const demoteThenDeliver = async () => {
      await setRole(approver.userId, A.orgId, "member");
      return approver.userId;
    };
    await expect(runSalesReport(params, fakeStep(1, [], demoteThenDeliver), 500)).rejects.toThrow(/no longer an admin/);
    expect((await rowOf(A.orgId, params.reportId))?.status).toBe("refused");
  }, 300_000);

  it("does not publish when the starter has left the company", async () => {
    const starter = await createTestUser("member", A.orgId);
    const params = await newRun(starter, 2026);
    const leaveThenApprove = async () => {
      await removeMember(starter.userId, A.orgId);
      return A.userId;
    };
    await expect(runSalesReport(params, fakeStep(1, [], leaveThenApprove), 500)).rejects.toThrow(/no longer a member/);
    expect((await rowOf(A.orgId, params.reportId))?.status).toBe("refused");
  }, 300_000);

  it("refuses to run for a user who is no longer a member", async () => {
    const gone = await createTestUser("member", A.orgId);
    const params = await newRun(gone, 2026);
    await removeMember(gone.userId, gone.orgId);
    await expect(runSalesReport(params, fakeStep(1))).rejects.toThrow(/no longer a member/);
    const row = await rowOf(A.orgId, params.reportId);
    expect(row?.status).toBe("refused");
    expect(row?.report).toBeNull();
  });

  it("cannot be pointed at another company's report", async () => {
    const theirs = await newRun(B, 2026);
    const forged = { ...theirs, envelope: { ...theirs.envelope, orgId: A.orgId, userId: A.userId } };
    await expect(runSalesReport(forged, fakeStep(1))).rejects.toThrow(/no report with this ID/);
    expect((await rowOf(B.orgId, theirs.reportId))?.status).toBe("queued");
  });

  it("retries a failed step in the real engine and still publishes", async () => {
    const params = await newRun(A, await busiestYear(A.orgId));
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      // read-page-1 fails twice, as if the database didn't answer, then works.
      await m.mockStepError({ name: "read-page-1" }, new Error("database unreachable"), 2);
      await m.mockEvent({ type: "report-approval", payload: { approverId: A.userId } });
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await instance.waitForStatus("complete");
    expect((await rowOf(A.orgId, params.reportId))?.status).toBe("published");
  }, 180_000);

  it("runs as a real Workflow instance", async () => {
    const year = await busiestYear(A.orgId);
    const params = await newRun(A, year);
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, params.reportId);
    await instance.modify(async (m) => {
      await m.mockEvent({ type: "report-approval", payload: { approverId: A.userId } });
    });
    await env.SALES_REPORT.create({ id: params.reportId, params });
    await instance.waitForStatus("complete");
    expect((await rowOf(A.orgId, params.reportId))?.status).toBe("published");
  });
});
