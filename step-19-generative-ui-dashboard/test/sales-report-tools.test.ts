import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { createTestUser, type TestUser } from "./auth";
import { callConfirmed, callTool, useToken } from "./mcp";
import { deleteCompanies, requireDatabase, seedProbe } from "./neon";

// start_sales_report, get_report_status and approve_report, called the way a client calls them.
// A and B each hold the one-order probe data, so a real run takes a few steps.

let A: TestUser; // a member of A: reports are open to every member
let B: TestUser;

beforeAll(async () => {
  requireDatabase();
  A = await createTestUser("member");
  B = await createTestUser("member");
  await deleteCompanies([A.orgId, B.orgId]);
  await seedProbe(A.orgId);
  await seedProbe(B.orgId);
}, 120_000);

afterAll(async () => {
  await deleteCompanies([A.orgId, B.orgId]);
}, 120_000);

async function yearOfProbeOrder(): Promise<number> {
  return forTenant({ orgId: A.orgId }, async (c) => {
    const found = await c.query<{ year: number }>("SELECT extract(year FROM order_date)::int AS year FROM orders WHERE org_id = $1 LIMIT 1", [A.orgId]);
    return found.rows[0]!.year;
  });
}

async function until(runId: string, wanted: string) {
  for (let i = 0; i < 60; i++) {
    const status = await callTool("get_report_status", { run_id: runId });
    if (status.structuredContent.status === wanted) return status;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`The report never became ${wanted}.`);
}

describe("report tools", () => {
  let runId = "";

  it("starts a run, returns its ID at once, and the status shows a summary awaiting approval", async () => {
    useToken(A.token);
    const started = await callTool("start_sales_report", { year: await yearOfProbeOrder() });
    expect(started.isError).toBeFalsy();
    expect(started.structuredContent.already_running).toBe(false);
    runId = started.structuredContent.run_id;

    const done = await until(runId, "awaiting_approval");
    expect(done.structuredContent).toMatchObject({ finished: true, error: null, current_step: "wait-for-approval" });
    expect(done.structuredContent.summary.totals.orders).toBe(1);
  }, 240_000);

  it("shows a colleague the company's run, and another company nothing", async () => {
    const colleague = await createTestUser("member", A.orgId);
    useToken(colleague.token);
    expect((await callTool("get_report_status", { run_id: runId })).isError).toBeFalsy();

    useToken(B.token);
    const theirs = await callTool("get_report_status", { run_id: runId });
    const madeUp = crypto.randomUUID();
    const nobody = await callTool("get_report_status", { run_id: madeUp });
    expect(theirs.isError).toBe(true);
    expect(theirs.structuredContent).toBeUndefined();
    expect(theirs.content[0]!.text).toBe(nobody.content[0]!.text);
  }, 120_000);

  it("refuses approval by a member and by another company's admin, then publishes for this company's admin", async () => {
    useToken(A.token);
    const member = await callConfirmed("approve_report", { run_id: runId });
    expect(member.isError).toBe(true);
    expect(member.content[0]!.text).toContain("403");

    useToken((await createTestUser("admin", B.orgId)).token);
    const outsider = await callConfirmed("approve_report", { run_id: runId });
    expect(outsider.isError).toBe(true);
    expect(outsider.content[0]!.text).toContain("No report with that run_id");

    useToken((await createTestUser("admin", A.orgId)).token);
    expect((await callConfirmed("approve_report", { run_id: runId })).structuredContent).toEqual({ run_id: runId, status: "approval_sent" });
    await until(runId, "published");
    expect((await callConfirmed("approve_report", { run_id: runId })).structuredContent.status).toBe("already_published");
  }, 240_000);

  it("hands back the run that is still being built instead of starting a second", async () => {
    const waiting = crypto.randomUUID();
    await forTenant(A, (c) =>
      c.query("INSERT INTO reports (org_id, report_id, started_by, request_id, year) VALUES ($1, $2, $3, 'tools-test', 2001)", [
        A.orgId,
        waiting,
        A.userId,
      ]),
    );
    useToken(A.token);
    const again = await callTool("start_sales_report", { year: 2001 });
    expect(again.structuredContent).toEqual({ run_id: waiting, year: 2001, already_running: true });
  }, 120_000);
});
