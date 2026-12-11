import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { handleImportQueue } from "../src/imports/consumer";
import type { ImportBatch, ImportOrder } from "../src/imports/message";
import { createTestUser, removeMember, setRole, type TestUser } from "./auth";
import { deleteCompanies, requireDatabase, seedFromDemo, seedProbe, withOwner } from "./neon";

// The queue consumer (src/imports/consumer.ts) against the Neon dev branch.
//
// Messages are delivered by calling handleImportQueue with a hand-made
// MessageBatch whose messages record ack() and retry(): exactly what Cloudflare
// hands the Worker's queue() handler, without a real queue in between. The
// imports rows are inserted directly, as bulk_import_orders would, so no test
// depends on the local queue delivering in the background.
//
//   A = a copy of the demo data (customers 1 to 13, products 1 to 10, 405 orders)
//   B = the probe company (customer 1 and product 1 only)
// Every row is deleted in afterAll (deleteCompanies also clears imports and import_rows).

const QUEUE = "learn-mcp-step-13-order-imports";
const DLQ = `${QUEUE}-dlq`;
const DATE = "2026-11-02";

let A: TestUser; // A's admin, who starts most imports
let B: TestUser; // B's admin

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

// --- helpers ---------------------------------------------------------------

type Delivered = { acked: boolean; retried: { delaySeconds?: number } | null };

// A MessageBatch as Cloudflare would hand it over. Each message records what
// the consumer did with it.
function batchOf(queue: string, bodies: unknown[], attempts = 1): { batch: MessageBatch<unknown>; results: Delivered[] } {
  const results: Delivered[] = bodies.map(() => ({ acked: false, retried: null }));
  const messages = bodies.map((body, i) => ({
    id: `msg-${i}-${crypto.randomUUID()}`,
    timestamp: new Date(),
    body,
    attempts,
    ack: () => {
      results[i]!.acked = true;
    },
    retry: (opts?: { delaySeconds?: number }) => {
      results[i]!.retried = opts ?? {};
    },
  }));
  const batch = {
    queue,
    messages,
    ackAll: () => messages.forEach((m) => m.ack()),
    retryAll: () => messages.forEach((m) => m.retry()),
  } as unknown as MessageBatch<unknown>;
  return { batch, results };
}

async function deliver(queue: string, ...bodies: unknown[]): Promise<Delivered[]> {
  const { batch, results } = batchOf(queue, bodies);
  await handleImportQueue(batch);
  return results;
}

// One CSV order: rows are [customer, product, quantity, date?], numbered from firstRow.
function order(ref: string, firstRow: number, lines: [string, string, string, string?][]): ImportOrder {
  return {
    ref,
    rows: lines.map(([customerId, productId, quantity, orderDate], i) => ({
      rowNo: firstRow + i,
      orderDate: orderDate ?? DATE,
      customerId,
      productId,
      quantity,
    })),
  };
}

function message(who: TestUser, importId: string, batchNo: number, orders: ImportOrder[], orgId = who.orgId): ImportBatch {
  return { v: 1, envelope: { orgId, userId: who.userId, requestId: "import-consumer-test" }, importId, batchNo, orders };
}

// What bulk_import_orders saves before it queues anything.
async function startImport(who: TestUser, totals: { rows: number; orders: number; batches: number }): Promise<string> {
  const importId = crypto.randomUUID();
  await forTenant(who, (c) =>
    c.query(
      `INSERT INTO imports (org_id, import_id, started_by, request_id, total_rows, total_orders, total_batches)
       VALUES ($1, $2, $3, 'import-consumer-test', $4, $5, $6)`,
      [who.orgId, importId, who.userId, totals.rows, totals.orders, totals.batches],
    ),
  );
  return importId;
}

type State = {
  status: string | null;
  refused_reason: string | null;
  rows: { row_no: number; ok: boolean; order_id: number | null; reason: string | null }[];
  orders: { import_ref: string; order_id: number; lines: number }[];
};

// Everything one import left in one company, read the way a tool would (RLS on).
async function stateOf(orgId: string, importId: string): Promise<State> {
  return forTenant({ orgId }, async (c) => {
    const imp = await c.query<{ status: string; refused_reason: string | null }>(
      "SELECT status, refused_reason FROM imports WHERE org_id = $1 AND import_id = $2",
      [orgId, importId],
    );
    const rows = await c.query<State["rows"][number]>(
      "SELECT row_no, ok, order_id, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 ORDER BY row_no",
      [orgId, importId],
    );
    const orders = await c.query<State["orders"][number]>(
      `SELECT o.import_ref, o.order_id,
              (SELECT count(*)::int FROM order_items i WHERE i.org_id = o.org_id AND i.order_id = o.order_id) AS lines
       FROM orders o WHERE o.org_id = $1 AND o.import_id = $2 ORDER BY o.import_ref`,
      [orgId, importId],
    );
    return { status: imp.rows[0]?.status ?? null, refused_reason: imp.rows[0]?.refused_reason ?? null, rows: rows.rows, orders: orders.rows };
  });
}

async function orderCount(orgId: string): Promise<number> {
  const r = await forTenant({ orgId }, (c) => c.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]));
  return r.rows[0]!.n;
}

const ACKED: Delivered = { acked: true, retried: null };

// --- tests -----------------------------------------------------------------

describe("the import queue consumer", () => {
  it("imports a good batch: its orders, a result for every row, and the import finishes", async () => {
    const importId = await startImport(A, { rows: 3, orders: 2, batches: 1 });
    const results = await deliver(
      QUEUE,
      message(A, importId, 1, [
        order("G-1", 2, [
          ["1", "1", "2"],
          ["1", "2", "1"],
        ]),
        order("G-2", 4, [["2", "3", "5"]]),
      ]),
    );
    expect(results).toEqual([ACKED]);

    const s = await stateOf(A.orgId, importId);
    expect(s.status).toBe("finished");
    expect(s.orders.map((o) => [o.import_ref, o.lines])).toEqual([
      ["G-1", 2],
      ["G-2", 1],
    ]);
    expect(s.rows.map((r) => [r.row_no, r.ok, r.reason])).toEqual([
      [2, true, null],
      [3, true, null],
      [4, true, null],
    ]);
    // Each row points at the order it became.
    const byRef = new Map(s.orders.map((o) => [o.import_ref, o.order_id]));
    expect(s.rows.map((r) => r.order_id)).toEqual([byRef.get("G-1"), byRef.get("G-1"), byRef.get("G-2")]);
  }, 120_000);

  it("delivering the SAME message twice changes nothing the second time (at-least-once delivery)", async () => {
    const importId = await startImport(A, { rows: 2, orders: 2, batches: 1 });
    const body = message(A, importId, 1, [order("D-1", 2, [["3", "4", "1"]]), order("D-2", 3, [["4", "5", "2"]])]);

    expect(await deliver(QUEUE, body)).toEqual([ACKED]);
    const before = await orderCount(A.orgId);
    const first = await stateOf(A.orgId, importId);

    // The redelivery is acked, not retried, and writes nothing.
    expect(await deliver(QUEUE, body)).toEqual([ACKED]);
    expect(await orderCount(A.orgId)).toBe(before);
    expect(await stateOf(A.orgId, importId)).toEqual(first);

    // Even if the import were still open, the (import, order_ref) key holds:
    // reopen it and deliver once more, and still no second order appears.
    await forTenant(A, (c) => c.query("UPDATE imports SET status = 'running', finished_at = NULL WHERE org_id = $1 AND import_id = $2", [A.orgId, importId]));
    expect(await deliver(QUEUE, body)).toEqual([ACKED]);
    expect(await orderCount(A.orgId)).toBe(before);
    const again = await stateOf(A.orgId, importId);
    expect(again.orders).toEqual(first.orders);
    expect(again.rows).toEqual(first.rows);
  }, 120_000);

  it("records bad rows with a reason, and still imports the good orders", async () => {
    const importId = await startImport(A, { rows: 4, orders: 4, batches: 1 });
    const results = await deliver(
      QUEUE,
      message(A, importId, 1, [
        order("M-1", 2, [["5", "6", "1"]]),
        order("M-2", 3, [["5", "6", "1", "14/03/2025"]]),
        order("M-3", 4, [["999", "6", "1"]]),
        order("M-4", 5, [["5", "999", "1"]]),
      ]),
    );
    expect(results).toEqual([ACKED]);

    const s = await stateOf(A.orgId, importId);
    expect(s.status).toBe("finished");
    expect(s.orders.map((o) => o.import_ref)).toEqual(["M-1"]);
    const byRow = new Map(s.rows.map((r) => [r.row_no, r]));
    expect(byRow.get(2)).toMatchObject({ ok: true, reason: null });
    expect(byRow.get(3)).toMatchObject({ ok: false, order_id: null });
    expect(byRow.get(3)!.reason).toMatch(/order_date "14\/03\/2025" isn't a date/);
    expect(byRow.get(4)!.reason).toBe("Customer 999 isn't a customer of this company.");
    expect(byRow.get(5)!.reason).toBe("Product 999 isn't in this company's catalog.");
  }, 120_000);
});

describe("authority at run time: the user is re-checked before each message writes", () => {
  for (const [what, change] of [
    ["removed from the company", (u: TestUser) => removeMember(u.userId, u.orgId)],
    ["demoted to member", (u: TestUser) => setRole(u.userId, u.orgId, "member")],
  ] as const) {
    it(`stops the import when its admin is ${what} between two batches`, async () => {
      // A second admin of A's company, so A's own admin keeps their rights.
      const admin = await createTestUser("admin", A.orgId);
      const importId = await startImport(admin, { rows: 2, orders: 2, batches: 2 });

      expect(await deliver(QUEUE, message(admin, importId, 1, [order("R-1", 2, [["6", "7", "1"]])]))).toEqual([ACKED]);
      expect((await stateOf(A.orgId, importId)).orders.map((o) => o.import_ref)).toEqual(["R-1"]);

      await change(admin);
      const before = await orderCount(A.orgId);

      // The second batch is acked (a retry would fail the same way) and writes no order.
      expect(await deliver(QUEUE, message(admin, importId, 2, [order("R-2", 3, [["7", "8", "1"]])]))).toEqual([ACKED]);
      expect(await orderCount(A.orgId)).toBe(before);

      const s = await stateOf(A.orgId, importId);
      expect(s.status).toBe("refused");
      expect(s.refused_reason).toMatch(what.startsWith("removed") ? /no longer a member/ : /no longer a company admin/);
      expect(s.orders.map((o) => o.import_ref)).toEqual(["R-1"]);
      expect(s.rows.map((r) => r.row_no)).toEqual([2]);
    }, 120_000);
  }
});

describe("messages that don't match the import are acked and write nothing", () => {
  it("an envelope naming company B with company A's import_id: nothing in either company", async () => {
    const importId = await startImport(A, { rows: 1, orders: 1, batches: 1 });
    const [aBefore, bBefore] = [await orderCount(A.orgId), await orderCount(B.orgId)];

    // B's admin, B's company, A's import: the consumer opens B's data only, where
    // the import doesn't exist. Customer and product 1 exist in both companies.
    const results = await deliver(QUEUE, message(B, importId, 1, [order("X-1", 2, [["1", "1", "1"]])]));
    expect(results).toEqual([ACKED]);

    expect([await orderCount(A.orgId), await orderCount(B.orgId)]).toEqual([aBefore, bBefore]);
    const a = await stateOf(A.orgId, importId);
    expect(a).toMatchObject({ status: "queued", rows: [], orders: [] });
    expect((await stateOf(B.orgId, importId)).status).toBeNull();
  }, 120_000);

  it("a message from a user other than the one who started the import", async () => {
    const importId = await startImport(A, { rows: 1, orders: 1, batches: 1 });
    // Another admin of the SAME company: allowed to import, but not this import.
    const other = await createTestUser("admin", A.orgId);
    const before = await orderCount(A.orgId);

    expect(await deliver(QUEUE, message(other, importId, 1, [order("U-1", 2, [["1", "1", "1"]])]))).toEqual([ACKED]);
    expect(await orderCount(A.orgId)).toBe(before);
    expect(await stateOf(A.orgId, importId)).toMatchObject({ status: "queued", rows: [], orders: [] });
  }, 120_000);

  it("a body that isn't an import message at all", async () => {
    expect(await deliver(QUEUE, { hello: "world" }, "not even an object")).toEqual([ACKED, ACKED]);
  }, 60_000);
});

describe("the dead-letter queue's consumer", () => {
  it("fails the rows of a message that ran out of retries, keeps what worked, and finishes the import", async () => {
    const importId = await startImport(A, { rows: 3, orders: 2, batches: 2 });
    const batch1 = message(A, importId, 1, [
      order("L-1", 2, [
        ["8", "9", "1"],
        ["8", "10", "1"],
      ]),
    ]);
    const batch2 = message(A, importId, 2, [order("L-2", 4, [["9", "1", "1"]])]);

    expect(await deliver(QUEUE, batch1)).toEqual([ACKED]);
    const okRows = (await stateOf(A.orgId, importId)).rows;

    // Batch 2 gave up on the main queue and arrives on the DLQ. Batch 1 is sent
    // there too, to prove a recorded success is never overwritten.
    expect(await deliver(DLQ, batch2, batch1)).toEqual([ACKED, ACKED]);

    const s = await stateOf(A.orgId, importId);
    expect(s.status).toBe("finished");
    expect(s.orders.map((o) => o.import_ref)).toEqual(["L-1"]);
    expect(s.rows.filter((r) => r.row_no < 4)).toEqual(okRows);
    const lost = s.rows.find((r) => r.row_no === 4)!;
    expect(lost).toMatchObject({ ok: false, order_id: null });
    expect(lost.reason).toMatch(/Import these rows again/);
  }, 120_000);
});

describe("a passing failure is retried, not acked", () => {
  it("retries the message, with a delay, when the company's database can't be reached", async () => {
    // A company whose tenants row names a Hyperdrive binding this Worker doesn't
    // have: opening its database throws, exactly like an unreachable database.
    const broken = await createTestUser("admin");
    await withOwner((o) =>
      o.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_NOT_ON_THIS_WORKER')", [broken.orgId]),
    );
    try {
      const body = message(broken, crypto.randomUUID(), 1, [order("E-1", 2, [["1", "1", "1"]])]);
      const { batch, results } = batchOf(QUEUE, [body], 2);
      await handleImportQueue(batch);
      // Second attempt: 30 * 2^(2-1) = 60 seconds.
      expect(results).toEqual([{ acked: false, retried: { delaySeconds: 60 } }]);
    } finally {
      await deleteCompanies([broken.orgId]);
    }
  }, 120_000);
});
