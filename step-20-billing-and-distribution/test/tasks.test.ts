import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { createTestUser, removeMember, type TestUser } from "./auth";
import { taskRpc, useToken } from "./mcp";
import { deleteCompanies, requireDatabase, seedProbe } from "./neon";

// generate_sales_report as an MCP task (step 14), called the way a client that
// declared the Tasks extension calls it: tools/call, then tasks/get,
// tasks/update and tasks/cancel. A and B hold the one-order probe data.

let A: TestUser; // the member who starts reports
let adminA: TestUser;
let B: TestUser;
let year = 0;

beforeAll(async () => {
  requireDatabase();
  A = await createTestUser("member");
  B = await createTestUser("member");
  await deleteCompanies([A.orgId, B.orgId]);
  await seedProbe(A.orgId);
  await seedProbe(B.orgId);
  adminA = await createTestUser("admin", A.orgId);
  year = await forTenant({ orgId: A.orgId }, async (c) => {
    const found = await c.query<{ year: number }>("SELECT extract(year FROM order_date)::int AS year FROM orders WHERE org_id = $1 LIMIT 1", [A.orgId]);
    return found.rows[0]!.year;
  });
}, 120_000);

afterAll(async () => {
  await deleteCompanies([A.orgId, B.orgId]);
}, 120_000);

const start = (y: number, withTasks = true) => taskRpc("tools/call", { name: "generate_sales_report", arguments: { year: y } }, "generate_sales_report", withTasks);
const get = (taskId: string) => taskRpc("tasks/get", { taskId }, taskId);

async function until(taskId: string, wanted: string) {
  for (let i = 0; i < 60; i++) {
    const { result } = await get(taskId);
    if (result?.status === wanted) return result;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`The task never became ${wanted}.`);
}

describe("generate_sales_report as a task", () => {
  it("advertises the extension, returns a task handle at once, and follows it to input_required", async () => {
    useToken(A.token);
    const started = await start(year);
    expect(started.result).toMatchObject({ resultType: "task", status: "working" });
    const taskId = started.result.taskId as string;
    // The handle is the Workflow instance ID, and the row exists before the answer does.
    expect(taskId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await (await env.SALES_REPORT.get(taskId)).status()).toBeTruthy();

    const waiting = await until(taskId, "input_required");
    expect(waiting.resultType).toBe("complete");
    const keys = Object.keys(waiting.inputRequests);
    expect(keys).toEqual([`approve-${taskId}`]);
    expect(waiting.inputRequests[keys[0]!].method).toBe("elicitation/create");
  }, 240_000);

  it("gives a client without Tasks support the step 13 answer, which get_report_status follows", async () => {
    useToken(A.token);
    const plain = await start(year, false);
    // An ordinary answer, never a task.
    expect(plain.result.resultType).not.toBe("task");
    expect(plain.result.taskId).toBeUndefined();
    expect(plain.result.structuredContent).toMatchObject({ year, already_running: expect.any(Boolean) });
    const status = await taskRpc("tools/call", { name: "get_report_status", arguments: { run_id: plain.result.structuredContent.run_id } }, "get_report_status", false);
    expect(status.result.isError).toBeFalsy();
  }, 240_000);

  it("refuses another company's task ID on get, update and cancel, exactly like one that doesn't exist", async () => {
    useToken(A.token);
    const taskId = (await start(year)).result.taskId as string;

    useToken(B.token);
    const madeUp = crypto.randomUUID();
    for (const [method, extra] of [
      ["tasks/get", {}],
      ["tasks/update", { inputResponses: {} }],
      ["tasks/cancel", {}],
    ] as const) {
      const theirs = await taskRpc(method, { taskId, ...extra }, taskId);
      const nobody = await taskRpc(method, { taskId: madeUp, ...extra }, madeUp);
      expect(theirs.error?.code).toBe(-32602);
      expect(theirs.error?.message).toBe(nobody.error?.message);
    }
    // And B's attempt changed nothing for A.
    useToken(A.token);
    expect((await get(taskId)).result.status).not.toBe("cancelled");
  }, 240_000);

  it("cancelling a task terminates its Workflow run", async () => {
    useToken(A.token);
    const taskId = (await start(year + 1)).result.taskId as string;
    const cancelled = await taskRpc("tasks/cancel", { taskId }, taskId);
    expect(cancelled.result?.resultType).toBe("complete");

    expect((await get(taskId)).result.status).toBe("cancelled");
    let status = "";
    for (let i = 0; i < 30 && status !== "terminated"; i++) {
      status = (await (await env.SALES_REPORT.get(taskId)).status()).status;
      if (status !== "terminated") await new Promise((r) => setTimeout(r, 1_000));
    }
    expect(status).toBe("terminated");
    // A second cancel is acknowledged and changes nothing.
    expect((await taskRpc("tasks/cancel", { taskId }, taskId)).result?.resultType).toBe("complete");
  }, 240_000);

  it("takes the answer only from the person who started it, an admin, then completes with the report as the result", async () => {
    useToken(adminA.token);
    const taskId = (await start(year + 2)).result.taskId as string;
    // A different year has no orders: the run still builds an empty report and waits.
    await until(taskId, "input_required");
    const answer = { inputResponses: { [`approve-${taskId}`]: { action: "accept", content: { approve: true } } } };

    // A member of the same company may not answer, even though it is not their task.
    useToken(A.token);
    const refused = await taskRpc("tasks/update", { taskId, ...answer }, taskId);
    expect(refused.error?.code).toBe(-32602);
    // Another admin of the same company may not answer someone else's task.
    useToken((await createTestUser("admin", A.orgId)).token);
    expect((await taskRpc("tasks/update", { taskId, ...answer }, taskId)).error?.code).toBe(-32602);
    // Another company's admin can't even see it.
    useToken((await createTestUser("admin", B.orgId)).token);
    expect((await taskRpc("tasks/update", { taskId, ...answer }, taskId)).error?.code).toBe(-32602);

    useToken(adminA.token);
    const accepted = await taskRpc("tasks/update", { taskId, ...answer }, taskId);
    expect(accepted.error).toBeUndefined();
    expect(accepted.result?.resultType).toBe("complete");
    const done = await until(taskId, "completed");
    expect(done.result.structuredContent).toMatchObject({ run_id: taskId, published: true });
  }, 240_000);

  it("cancels a task that waits for a person who has since left the company", async () => {
    const leaver = await createTestUser("member", A.orgId);
    useToken(leaver.token);
    const taskId = (await start(year + 3)).result.taskId as string;
    await until(taskId, "input_required");

    await removeMember(leaver.userId, A.orgId);
    useToken(adminA.token);
    const after = await get(taskId);
    expect(after.result.status).toBe("cancelled");
    expect(after.result.statusMessage).toContain("no longer a member");
    // An answer arriving now changes nothing.
    const late = await taskRpc("tasks/update", { taskId, inputResponses: { [`approve-${taskId}`]: { action: "accept", content: { approve: true } } } }, taskId);
    expect(late.error).toBeUndefined();
    expect(late.result?.resultType).toBe("complete");
    expect((await get(taskId)).result.status).toBe("cancelled");
  }, 240_000);
});
