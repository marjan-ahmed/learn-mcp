import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteCompanies, PROBE, requireDatabase, seedFromDemo, seedProbe } from "./neon";

// list_orders and get_sales_summary against the Neon dev branch, with three
// throwaway companies (the same set-up as sales.test.ts):
//   seeded = a copy of the demo data: 405 orders, 2025-12-01 to 2026-11-30
//   probe  = one unmistakable 999 x 9,999.00 sale, which must never leak
//   empty  = no sales rows at all

let seeded: TestUser;
let probe: TestUser;
let empty: TestUser;

beforeAll(async () => {
  requireDatabase();
  seeded = await createTestUser("member");
  probe = await createTestUser("member");
  empty = await createTestUser("member");
  await deleteCompanies([seeded.orgId, probe.orgId, empty.orgId]);
  await seedFromDemo(seeded.orgId);
  await seedProbe(probe.orgId);
}, 120_000);

afterAll(async () => {
  await deleteCompanies([seeded.orgId, probe.orgId, empty.orgId]);
}, 120_000);

type Order = { order_id: number; order_date: string; customer_id: number; customer: string; total: number };

// Follows nextCursor until the last page; returns every order and the page count.
async function allPages(args: Record<string, unknown>): Promise<{ orders: Order[]; pages: number }> {
  const orders: Order[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const r = await callTool("list_orders", cursor ? { ...args, cursor } : args);
    expect(r.isError, r.content[0]?.text).toBeFalsy();
    orders.push(...r.structuredContent.orders);
    cursor = r.structuredContent.nextCursor;
    pages++;
    expect(pages, "too many pages: the cursor isn't moving").toBeLessThan(50);
  } while (cursor);
  return { orders, pages };
}

describe("list_orders", () => {
  it("returns a first page of 20, newest first, with a cursor for more", async () => {
    useToken(seeded.token);
    const r = await callTool("list_orders", {});
    expect(r.isError).toBeFalsy();
    const orders = r.structuredContent.orders as Order[];
    expect(orders).toHaveLength(20);
    expect(orders[0]!.order_date).toBe("2026-11-30");
    expect(r.structuredContent.nextCursor).toEqual(expect.any(String));
    expect(r.content[0]!.text).toContain("nextCursor");
  });

  it("pages through every order exactly once, in order", async () => {
    useToken(seeded.token);
    const { orders, pages } = await allPages({ limit: 50 });
    expect(orders).toHaveLength(405);
    expect(new Set(orders.map((o) => o.order_id)).size).toBe(405);
    expect(pages).toBe(9); // 8 full pages of 50, then 5
    for (let i = 1; i < orders.length; i++) {
      const [a, b] = [orders[i - 1]!, orders[i]!];
      const descending = a.order_date > b.order_date || (a.order_date === b.order_date && a.order_id > b.order_id);
      expect(descending, `row ${i} is out of order`).toBe(true);
    }
    // Nine pages in a row, each its own transaction: allow more than 30 s.
  }, 120_000);

  it("filters by date range, customer and product", async () => {
    useToken(seeded.token);
    const jan = await allPages({ from: "2026-01-01", to: "2026-01-31", limit: 50 });
    expect(jan.orders).toHaveLength(34);
    for (const o of jan.orders) expect(o.order_date).toMatch(/^2026-01-/);

    const amna = await allPages({ customer_id: 1, limit: 50 });
    expect(amna.orders).toHaveLength(41);
    expect(amna.pages).toBe(1);
    expect(new Set(amna.orders.map((o) => o.customer))).toEqual(new Set(["Amna Traders"]));

    // Orders that include product 1 (A5 Notebook); 79 of them, over two pages.
    const notebook = await allPages({ product_id: 1, limit: 50 });
    expect(notebook.orders).toHaveLength(79);
    expect(notebook.pages).toBe(2);
    // Several paged calls in a row: allow more than 30 s.
  }, 120_000);

  it("refuses a made-up cursor, a cursor reused with other filters, a backwards range and a page that's too big", async () => {
    useToken(seeded.token);
    const bad = await callTool("list_orders", { cursor: "not-a-real-cursor" });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toContain("nextCursor");

    const first = await callTool("list_orders", { customer_id: 1, limit: 5 });
    const reused = await callTool("list_orders", { customer_id: 2, limit: 5, cursor: first.structuredContent.nextCursor });
    expect(reused.isError).toBe(true);
    expect(reused.content[0]!.text).toContain("different filters");

    expect((await callTool("list_orders", { from: "2026-05-01", to: "2026-01-01" })).isError).toBe(true);
    expect((await callTool("list_orders", { limit: 51 })).isError).toBe(true);
  });

  it("shows only the caller's own company's orders", async () => {
    useToken(probe.token);
    const mine = await allPages({});
    expect(mine.orders).toHaveLength(1);
    expect(mine.orders[0]).toMatchObject({ customer: PROBE.customer, total: 9999 * 999 });

    // The same customer id in another company is a different customer.
    useToken(seeded.token);
    const seen = await allPages({ customer_id: 1, limit: 50 });
    expect(seen.orders.map((o) => o.customer)).not.toContain(PROBE.customer);
  });

  it("says so, with a seeding hint, when the company has no orders", async () => {
    useToken(empty.token);
    const r = await callTool("list_orders", {});
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ orders: [], nextCursor: null });
    expect(r.content[0]!.text).toContain("db:seed");
  });
});

describe("get_sales_summary", () => {
  it("totals by month: the latest 12 months, oldest first, adding up to the whole period", async () => {
    useToken(seeded.token);
    const r = await callTool("get_sales_summary", { group_by: "month" });
    expect(r.isError).toBeFalsy();
    const months = r.structuredContent.groups as { month: string; orders: number; revenue: number }[];
    expect(months.map((m) => m.month)[0]).toBe("2025-12");
    expect(months.map((m) => m.month).at(-1)).toBe("2026-11");
    expect(months).toHaveLength(12);
    expect(r.structuredContent.totals).toEqual({ orders: 405, revenue: 116258.65, average_order_value: 287.06 });
    expect(months.reduce((s, m) => s + m.orders, 0)).toBe(405);
    expect(months.reduce((s, m) => s + m.revenue, 0)).toBeCloseTo(116258.65, 2);
    expect(r.structuredContent.truncated).toBe(false);
  });

  it("totals by product and by customer, best first, with ids list_orders accepts", async () => {
    useToken(seeded.token);
    const products = await callTool("get_sales_summary", { group_by: "product", limit: 1 });
    expect(products.structuredContent.groups[0]).toMatchObject({ product: "Label Printer", units: 284, revenue: 36636 });
    expect(products.structuredContent.groups[0].product_id).toEqual(expect.any(Number));
    expect(products.structuredContent).toMatchObject({ totalGroups: 10, truncated: true });

    const customers = await callTool("get_sales_summary", { group_by: "customer", limit: 24 });
    expect(customers.structuredContent.totalGroups).toBe(13);
    const best = customers.structuredContent.groups[0];
    // The id works as a list_orders filter, and the order counts agree.
    const theirOrders = await allPages({ customer_id: best.customer_id, limit: 50 });
    expect(theirOrders.orders).toHaveLength(best.orders);
    // Two summaries plus a paged list_orders: allow more than 30 s.
  }, 120_000);

  it("respects the date range and refuses a backwards one or an unknown grouping", async () => {
    useToken(seeded.token);
    const q1 = await callTool("get_sales_summary", { group_by: "month", from: "2026-01-01", to: "2026-03-31" });
    expect(q1.structuredContent.groups.map((m: { month: string }) => m.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect((await callTool("get_sales_summary", { group_by: "month", from: "2026-05-01", to: "2026-01-01" })).isError).toBe(true);
    expect((await callTool("get_sales_summary", { group_by: "region" })).isError).toBe(true);
    expect((await callTool("get_sales_summary", { group_by: "month", limit: 25 })).isError).toBe(true);
  });

  it("summarizes only the caller's own company", async () => {
    useToken(probe.token);
    const r = await callTool("get_sales_summary", { group_by: "product" });
    expect(r.structuredContent.groups).toEqual([
      expect.objectContaining({ product: PROBE.product, units: 999, revenue: 9999 * 999 }),
    ]);
    useToken(seeded.token);
    const seen = await callTool("get_sales_summary", { group_by: "customer", limit: 24 });
    expect(seen.structuredContent.groups.map((g: { customer: string }) => g.customer)).not.toContain(PROBE.customer);
  });

  it("answers with no groups, and a seeding hint, for a company with no sales", async () => {
    useToken(empty.token);
    const r = await callTool("get_sales_summary", { group_by: "customer" });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ groups: [], totalGroups: 0, truncated: false, totals: { orders: 0, revenue: 0 } });
    expect(r.content[0]!.text).toContain("db:seed");
  });
});
