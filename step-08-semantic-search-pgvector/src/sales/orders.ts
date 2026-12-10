import { z } from "zod";

// list_orders: one page of the caller's orders, newest first.
//
// Pagination is "keyset" (also called seek), not OFFSET: the cursor remembers
// the last order of the page, (order_date, order_id), and the next page starts
// strictly after it. Two reasons (book lesson 17.4, keep responses small):
//   - It stays fast: Postgres jumps straight to that spot with the
//     orders (org_id, order_date) index instead of counting past skipped rows.
//   - It stays correct: if an order is added while someone is paging, OFFSET
//     would shift every later page by one row (a repeat or a skip); a keyset
//     page always starts right after the last row the caller saw.
//
// Parameters, all values (never SQL text):
//   $1 org_id (from the verified token)    $2 from date   $3 to date
//   $4 customer_id   $5 product_id         $6/$7 the cursor's (order_date, order_id)
//   $8 page size + 1 (one extra row tells us whether another page exists)
export const LIST_ORDERS_SQL = `
WITH p AS (
  SELECT $1::text AS org_id, $2::date AS d_from, $3::date AS d_to,
         $4::int AS customer_id, $5::int AS product_id,
         $6::date AS after_date, $7::int AS after_id, $8::int AS lim
)
SELECT o.order_id,
       to_char(o.order_date, 'YYYY-MM-DD')                         AS order_date,
       c.customer_id,
       c.name                                                      AS customer,
       c.city,
       count(i.product_id)::int                                    AS lines,
       coalesce(sum(i.quantity), 0)::int                           AS units,
       coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
FROM p
JOIN orders o         ON o.org_id = p.org_id
JOIN customers c      ON c.org_id = o.org_id AND c.customer_id = o.customer_id
LEFT JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
WHERE (p.d_from IS NULL OR o.order_date >= p.d_from)
  AND (p.d_to   IS NULL OR o.order_date <= p.d_to)
  AND (p.customer_id IS NULL OR o.customer_id = p.customer_id)
  -- "Orders that include this product": the whole order is still listed.
  AND (p.product_id IS NULL OR EXISTS (
        SELECT 1 FROM order_items f
        WHERE f.org_id = o.org_id AND f.order_id = o.order_id AND f.product_id = p.product_id))
  -- Keyset: strictly after the last row of the previous page.
  AND (p.after_date IS NULL OR (o.order_date, o.order_id) < (p.after_date, p.after_id))
GROUP BY o.order_id, o.order_date, c.customer_id, c.name, c.city
ORDER BY o.order_date DESC, o.order_id DESC
LIMIT (SELECT lim FROM p)`;

export type OrderRow = {
  order_id: number;
  order_date: string;
  customer_id: number;
  customer: string;
  city: string;
  lines: number;
  units: number;
  total: number;
};

export type OrderFilters = {
  from?: string | undefined;
  to?: string | undefined;
  customer_id?: number | undefined;
  product_id?: number | undefined;
};

// The cursor is opaque to the model: base64url of a small JSON object. It
// carries the filters it was made for, so it can't be reused with different
// ones (which would silently give a wrong page). It isn't signed: changing it
// can only move around inside the caller's own company, because the company
// always comes from the token, never from the cursor.
const CursorSchema = z.object({
  v: z.literal(1),
  d: z.iso.date(),
  id: z.number().int().positive(),
  f: z.string(),
});
type Cursor = z.infer<typeof CursorSchema>;

export function filterKey(f: OrderFilters): string {
  return [f.from ?? "", f.to ?? "", f.customer_id ?? "", f.product_id ?? ""].join("|");
}

export function encodeCursor(last: OrderRow, filters: OrderFilters): string {
  const json = JSON.stringify({ v: 1, d: last.order_date, id: last.order_id, f: filterKey(filters) } satisfies Cursor);
  return btoa(json).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

// Returns the cursor, or a reason it can't be used.
export function decodeCursor(cursor: string, filters: OrderFilters): Cursor | { problem: "unreadable" | "other_filters" } {
  let parsed: unknown;
  try {
    const b64 = cursor.replaceAll("-", "+").replaceAll("_", "/");
    parsed = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
  } catch {
    return { problem: "unreadable" };
  }
  const result = CursorSchema.safeParse(parsed);
  if (!result.success) return { problem: "unreadable" };
  if (result.data.f !== filterKey(filters)) return { problem: "other_filters" };
  return result.data;
}
