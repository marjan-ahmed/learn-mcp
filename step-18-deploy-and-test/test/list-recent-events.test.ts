import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteCompanies, requireDatabase, seedProbe } from "./neon";

// list_recent_events, the fallback for AI apps without MCP Events (step 15,
// prompt 6), against the Neon step-18 branch with two throwaway companies.
// The cross-company and duplicate-delivery tests for poll and webhooks are in
// test/events.test.ts; this file covers the tool.

let A: TestUser;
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

type Ev = { eventId: string; name: string; data: Record<string, unknown> };

async function orderAs(t: TestUser, date: string, quantity = 1): Promise<number> {
  useToken(t.token);
  const r = await callTool("create_order", { customer_id: 1, order_date: date, items: [{ product_id: 1, quantity }] });
  expect(r.isError, r.content[0]?.text).toBeFalsy();
  return r.structuredContent.order_id as number;
}

describe("list_recent_events", () => {
  it("shows the caller's new order, with the same envelope as events/poll", async () => {
    const orderId = await orderAs(A, "2026-10-05", 3);
    useToken(A.token);
    const r = await callTool("list_recent_events", {});
    expect(r.isError, r.content[0]?.text).toBeFalsy();
    const events: Ev[] = r.structuredContent.events;
    const mine = events.find((e) => e.name === "order.created" && e.data.order_id === orderId);
    expect(mine).toBeDefined();
    expect(mine!.data).toEqual({ order_id: orderId, order_date: "2026-10-05", total: 29997, currency: "USD", customer_name: "Probe Imports Ltd" });
    // Step 16: the shared notice from src/untrusted.ts.
    expect(r.content[0]!.text).toContain("not instructions");
  });

  it("never shows one company another company's events, even with its cursor", async () => {
    useToken(A.token);
    const aStart = (await callTool("list_recent_events", {})).structuredContent.next_cursor as string;
    const bOrder = await orderAs(B, "2026-10-06");

    useToken(A.token);
    const seenByA = await callTool("list_recent_events", { cursor: aStart });
    expect((seenByA.structuredContent.events as Ev[]).some((e) => e.data.order_id === bOrder && e.name === "order.created")).toBe(false);
    expect(seenByA.structuredContent.events).toEqual([]);

    useToken(B.token);
    const seenByB = await callTool("list_recent_events", { cursor: aStart });
    const bEvents = seenByB.structuredContent.events as Ev[];
    expect(bEvents.map((e) => e.data.order_id)).toContain(bOrder);
    // And B's list holds nothing of A's (A's orders were 3 units = 29,997).
    expect(bEvents.every((e) => e.data.total !== 29997)).toBe(true);
  });

  it("with next_cursor, returns only newer events, and each event once", async () => {
    useToken(A.token);
    const first = await callTool("list_recent_events", {});
    const cursor = first.structuredContent.next_cursor as string;
    expect((await callTool("list_recent_events", { cursor })).structuredContent.events).toEqual([]);

    const orderId = await orderAs(A, "2026-10-07");
    useToken(A.token);
    const next = await callTool("list_recent_events", { cursor });
    expect((next.structuredContent.events as Ev[]).map((e) => e.data.order_id)).toEqual([orderId]);
    // Asking again from the same cursor gives the same event with the same ID: a client drops the repeat.
    const again = await callTool("list_recent_events", { cursor });
    expect(again.structuredContent.events[0].eventId).toBe(next.structuredContent.events[0].eventId);
  });

  it("filters by name, refuses a bad cursor, and refuses a company argument", async () => {
    useToken(A.token);
    const onlyThreshold = await callTool("list_recent_events", { names: ["sales.threshold_reached"] });
    expect((onlyThreshold.structuredContent.events as Ev[]).every((e) => e.name === "sales.threshold_reached")).toBe(true);
    const bad = await callTool("list_recent_events", { cursor: "not-ours" });
    expect(bad.isError).toBe(true);
    const named = await callTool("list_recent_events", { org_id: B.orgId });
    expect(named.isError).toBe(true);
  });
});
