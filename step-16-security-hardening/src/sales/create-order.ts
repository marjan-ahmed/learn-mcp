import type { Client } from "pg";
import { recordOrderEvents } from "../events/outbox";
import type { TenantEnvelope } from "../tenant/envelope";

// Saves one order and its lines in ONE transaction: either the order and every
// line are stored, or nothing is (book lesson 19.6). Since prompt 6 the
// transaction is forTenant's (src/db/tenant.ts): the tool calls
// forTenant(getTenant(), (client) => saveOrder(client, orgId, input)), which
// runs BEGIN, sets the company for row-level security, runs this, and COMMITs,
// or ROLLBACKs if anything here throws. The tool validates the
// input shape first (src/tools/create-order.ts); this checks what only the
// database knows (does this customer, do these products, exist in THIS company?)
// and writes.
//
// The price: each line's unit_price is copied from products.price by the
// INSERT itself, in the same statement that reads it. That is the step 5
// design: order_items.unit_price is the price CHARGED on this sale, so a later
// price change never rewrites what an old order cost.
//
// The order number: orders.order_id is the company's own invoice number, so a
// new order gets the company's highest number + 1. Two orders saved at the same
// moment must not both take the same number, so the transaction first takes a
// lock for this company only (pg_advisory_xact_lock). Other companies never wait
// on it, and it is released at COMMIT or ROLLBACK (it is transaction-scoped, so
// it works the same inside forTenant's transaction).

export type NewOrder = {
  customerId: number;
  orderDate: string; // YYYY-MM-DD
  items: { productId: number; quantity: number }[];
  // Set by submit_draft. Saving the same draft twice returns the first order.
  draftId?: string;
  // Set by the bulk import consumer. Saving the same (import, order_ref) twice
  // returns the first order, so a redelivered queue message creates nothing new.
  importKey?: { importId: string; ref: string };
  // Step 15: record this order's events in the outbox, in THIS transaction
  // (src/events/outbox.ts). `envelope` is the step 7 tenant envelope of the
  // request or queue message that saves the order. `orderCreated` is false for
  // bulk imports: they never send order.created, but they still count toward
  // sales.threshold_reached. Left out (scripts, older tests), no events.
  events?: { envelope: TenantEnvelope; orderCreated: boolean };
};

export type SavedOrder = {
  order_id: number;
  order_date: string;
  customer_id: number;
  customer: string;
  city: string;
  lines: { product_id: number; product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
};

export type SaveResult =
  // eventIds: the events this save recorded in the outbox, to publish after
  // the COMMIT. Always empty when alreadySaved: an order saved before already
  // had its events, so a retry can't send them twice.
  | { ok: true; order: SavedOrder; alreadySaved: boolean; eventIds: string[] }
  | { ok: false; problem: "customer_not_found" }
  | { ok: false; problem: "products_not_found"; productIds: number[] };

// The statements, exported so test/query-scope.test.ts can run each one for
// one company with another company's rows present and prove it stays inside
// its own company even without row-level security. Every one names the
// company ($1) itself.
export const ORDER_SQL = {
  lock: "SELECT pg_advisory_xact_lock(hashtext('stockroom:orders:' || $1))",
  customer: "SELECT name, city FROM customers WHERE org_id = $1 AND customer_id = $2",
  products: "SELECT product_id FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])",
  nextId: "SELECT coalesce(max(order_id), 0)::int + 1 AS order_id FROM orders WHERE org_id = $1",
  insertOrder: "INSERT INTO orders (org_id, order_id, customer_id, order_date, draft_id) VALUES ($1, $2, $3, $4, $5)",
  // The order a draft already became, if it did, and that order's lines.
  byDraft: `SELECT o.order_id, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, o.customer_id, c.name, c.city
       FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
       WHERE o.org_id = $1 AND o.draft_id = $2`,
  savedLines: `SELECT oi.product_id, p.name AS product, oi.quantity, oi.unit_price::float8 AS unit_price,
              round(oi.quantity * oi.unit_price, 2)::float8 AS line_total
       FROM order_items oi JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
       WHERE oi.org_id = $1 AND oi.order_id = $2
       ORDER BY oi.product_id`,
  // Same, for an order an import already created (0015).
  insertImportedOrder:
    "INSERT INTO orders (org_id, order_id, customer_id, order_date, import_id, import_ref) VALUES ($1, $2, $3, $4, $5, $6)",
  byImport: `SELECT o.order_id, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, o.customer_id, c.name, c.city
       FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
       WHERE o.org_id = $1 AND o.import_id = $2 AND o.import_ref = $3`,
  // Names and current prices, to show a draft that isn't an order yet.
  catalog: "SELECT product_id, name, price::float8 AS price FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])",
  // All lines in one statement; the price comes from products, not from input.
  insertLines: `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, $2, x.product_id, x.quantity, pr.price
       FROM unnest($3::int[], $4::int[]) AS x(product_id, quantity)
       JOIN products pr ON pr.org_id = $1 AND pr.product_id = x.product_id
       RETURNING product_id, quantity, unit_price::float8 AS unit_price,
                 round(quantity * unit_price, 2)::float8 AS line_total,
                 (SELECT name FROM products p2 WHERE p2.org_id = $1 AND p2.product_id = order_items.product_id) AS product`,
} as const;

// Runs inside the caller's transaction (forTenant). A "not found" returns
// before anything is written, so the COMMIT that follows commits nothing; any
// error throws, and forTenant rolls the whole order back.
export async function saveOrder(client: Client, orgId: string, input: NewOrder): Promise<SaveResult> {
  const productIds = input.items.map((i) => i.productId);
  const quantities = input.items.map((i) => i.quantity);

  // One writer per company at a time for the next order number.
  await client.query(ORDER_SQL.lock, [orgId]);

  // Checked after the lock, so two submits of one draft at the same moment
  // can't both find nothing.
  if (input.draftId) {
    const saved = await savedFrom(client, orgId, ORDER_SQL.byDraft, [orgId, input.draftId]);
    if (saved) return { ok: true, order: saved, alreadySaved: true, eventIds: [] };
  }
  // Same for an import's order: after the lock, so two deliveries of one
  // message at the same moment can't both find nothing.
  if (input.importKey) {
    const saved = await savedFrom(client, orgId, ORDER_SQL.byImport, [orgId, input.importKey.importId, input.importKey.ref]);
    if (saved) return { ok: true, order: saved, alreadySaved: true, eventIds: [] };
  }

  // Both lookups name the company, and row-level security hides other
  // companies' rows anyway, so a customer or product of ANOTHER company is
  // simply "not found", with the same words as one that doesn't exist.
  const customer = await client.query<{ name: string; city: string }>(ORDER_SQL.customer, [orgId, input.customerId]);
  if (customer.rows.length === 0) return { ok: false, problem: "customer_not_found" };

  const found = await client.query<{ product_id: number }>(ORDER_SQL.products, [orgId, productIds]);
  const foundIds = new Set(found.rows.map((r) => r.product_id));
  const missing = productIds.filter((id) => !foundIds.has(id));
  if (missing.length > 0) return { ok: false, problem: "products_not_found", productIds: missing };

  const next = await client.query<{ order_id: number }>(ORDER_SQL.nextId, [orgId]);
  const orderId = next.rows[0]!.order_id;

  if (input.importKey) {
    await client.query(ORDER_SQL.insertImportedOrder, [orgId, orderId, input.customerId, input.orderDate, input.importKey.importId, input.importKey.ref]);
  } else {
    await client.query(ORDER_SQL.insertOrder, [orgId, orderId, input.customerId, input.orderDate, input.draftId ?? null]);
  }

  const lines = await client.query<SavedOrder["lines"][number]>(ORDER_SQL.insertLines, [orgId, orderId, productIds, quantities]);
  if (lines.rows.length !== input.items.length) {
    // Can't happen after the checks above; if it ever does, store nothing.
    throw new Error("order line count mismatch");
  }

  const order: SavedOrder = {
    order_id: orderId,
    order_date: input.orderDate,
    customer_id: input.customerId,
    customer: customer.rows[0]!.name,
    city: customer.rows[0]!.city,
    lines: lines.rows,
    total: sumLines(lines.rows),
  };

  // The outbox rows go in last, still inside the transaction: if anything
  // above or here throws, forTenant rolls back the order AND its events.
  const eventIds = input.events ? await recordOrderEvents(client, input.events.envelope, order, { orderCreated: input.events.orderCreated }) : [];

  return { ok: true, alreadySaved: false, order, eventIds };
}

export function sumLines(lines: { line_total: number }[]): number {
  return Math.round(lines.reduce((s, l) => s + l.line_total, 0) * 100) / 100;
}

// The order a draft or an import already became, if it did (byDraft or byImport).
async function savedFrom(client: Client, orgId: string, sql: string, params: unknown[]): Promise<SavedOrder | null> {
  const found = await client.query<{ order_id: number; order_date: string; customer_id: number; name: string; city: string }>(sql, params);
  const order = found.rows[0];
  if (!order) return null;
  const lines = await client.query<SavedOrder["lines"][number]>(ORDER_SQL.savedLines, [orgId, order.order_id]);
  return {
    order_id: order.order_id,
    order_date: order.order_date,
    customer_id: order.customer_id,
    customer: order.name,
    city: order.city,
    lines: lines.rows,
    total: sumLines(lines.rows),
  };
}
