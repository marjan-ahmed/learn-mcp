import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { saveOrder } from "../src/sales/create-order";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteCompanies, requireDatabase, seedFromDemo, seedProbe } from "./neon";

// create_order against the Neon dev branch, with throwaway companies:
//   seeded = a copy of the demo data (405 orders, so the next number is 406)
//   probe  = one customer (1) and one product (1) of its own
// Every row is deleted in afterAll.

let seeded: TestUser;
let probe: TestUser;

beforeAll(async () => {
  requireDatabase();
  seeded = await createTestUser("member");
  probe = await createTestUser("member");
  await deleteCompanies([seeded.orgId, probe.orgId]);
  await seedFromDemo(seeded.orgId);
  await seedProbe(probe.orgId);
}, 60_000);

afterAll(async () => {
  await deleteCompanies([seeded.orgId, probe.orgId]);
}, 60_000);

// Counts straight from the database, so a test sees exactly what was stored.
// Through forTenant, like a tool: row-level security shows only that company.
async function counts(orgId: string): Promise<{ orders: number; lines: number }> {
  const r = await forTenant({ orgId }, (c) =>
    c.query<{ orders: number; lines: number }>(
      `SELECT (SELECT count(*)::int FROM orders WHERE org_id = $1) AS orders,
              (SELECT count(*)::int FROM order_items WHERE org_id = $1) AS lines`,
      [orgId],
    ),
  );
  return r.rows[0]!;
}

async function price(orgId: string, productId: number): Promise<number> {
  const r = await forTenant({ orgId }, (c) =>
    c.query<{ price: number }>("SELECT price::float8 AS price FROM products WHERE org_id = $1 AND product_id = $2", [orgId, productId]),
  );
  return r.rows[0]!.price;
}

describe("create_order", () => {
  it("saves the order and its lines with the current catalog price copied in", async () => {
    useToken(seeded.token);
    const p1 = await price(seeded.orgId, 1);
    const p2 = await price(seeded.orgId, 2);

    const r = await callTool("create_order", { customer_id: 1, order_date: "2026-12-01", items: [{ product_id: 1, quantity: 2 }, { product_id: 2, quantity: 1 }] });
    expect(r.isError).toBeFalsy();
    const o = r.structuredContent;
    expect(o).toMatchObject({ order_id: 406, order_date: "2026-12-01", customer_id: 1, customer: "Amna Traders" });
    const byProduct = Object.fromEntries((o.lines as { product_id: number; unit_price: number }[]).map((l) => [l.product_id, l.unit_price]));
    expect(byProduct).toEqual({ 1: p1, 2: p2 });
    expect(o.total).toBeCloseTo(2 * p1 + p2, 2);
    expect(r.content[0]!.text).toContain("Saved order 406");

    expect(await counts(seeded.orgId)).toEqual({ orders: 406, lines: 812 });
  });

  it("keeps an old order's price when the catalog price changes later", async () => {
    useToken(seeded.token);
    const first = await callTool("create_order", { customer_id: 2, items: [{ product_id: 3, quantity: 1 }] });
    const oldPrice = first.structuredContent.lines[0].unit_price as number;

    await forTenant(seeded, (c) => c.query("UPDATE products SET price = price + 10 WHERE org_id = $1 AND product_id = 3", [seeded.orgId]));

    const second = await callTool("create_order", { customer_id: 2, items: [{ product_id: 3, quantity: 1 }] });
    expect(second.structuredContent.lines[0].unit_price).toBeCloseTo(oldPrice + 10, 2);

    const stored = await forTenant(seeded, (c) =>
      c.query<{ unit_price: number }>("SELECT unit_price::float8 AS unit_price FROM order_items WHERE org_id = $1 AND order_id = $2", [
        seeded.orgId,
        first.structuredContent.order_id,
      ]),
    );
    expect(stored.rows[0]!.unit_price).toBe(oldPrice);
  });

  it("defaults the date to today in UTC", async () => {
    useToken(seeded.token);
    const r = await callTool("create_order", { customer_id: 3, items: [{ product_id: 4, quantity: 1 }] });
    expect(r.structuredContent.order_date).toBe(new Date().toISOString().slice(0, 10));
  });

  it("refuses bad input with a clear error and saves nothing", async () => {
    useToken(seeded.token);
    const before = await counts(seeded.orgId);

    const bad: [Record<string, unknown>, RegExp][] = [
      [{ customer_id: 1, items: [] }, /items/i],
      [{ customer_id: 1, items: [{ product_id: 1, quantity: 0 }] }, /quantity/i],
      [{ customer_id: 1, items: [{ product_id: 1, quantity: 1.5 }] }, /quantity/i],
      [{ customer_id: -4, items: [{ product_id: 1, quantity: 1 }] }, /customer_id/i],
      [{ customer_id: 1, order_date: "07/12/2026", items: [{ product_id: 1, quantity: 1 }] }, /order_date/i],
      [{ customer_id: 1, items: [{ product_id: 1, quantity: 1, unit_price: 0.01 }] }, /unit_price|unrecognized/i],
      [{ customer_id: 1, org_id: "org_other", items: [{ product_id: 1, quantity: 1 }] }, /org_id|unrecognized/i],
      [{ customer_id: 1, items: [{ product_id: 1, quantity: 1 }, { product_id: 1, quantity: 2 }] }, /more than one line/],
      [{ customer_id: 1, order_date: "2999-01-01", items: [{ product_id: 1, quantity: 1 }] }, /in the future/],
      [{ customer_id: 1, order_date: "1999-12-31", items: [{ product_id: 1, quantity: 1 }] }, /before 2000-01-01/],
    ];
    for (const [args, message] of bad) {
      const r = await callTool("create_order", args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.content[0]!.text, JSON.stringify(args)).toMatch(message);
    }
    expect(await counts(seeded.orgId)).toEqual(before);
  });

  it("names the unknown customer or products and points to the lookup tools", async () => {
    useToken(seeded.token);
    const before = await counts(seeded.orgId);

    const noCustomer = await callTool("create_order", { customer_id: 999, items: [{ product_id: 1, quantity: 1 }] });
    expect(noCustomer.isError).toBe(true);
    expect(noCustomer.content[0]!.text).toContain("Nothing was saved: there is no customer 999 in your company");
    expect(noCustomer.content[0]!.text).toContain("get_sales_summary");

    const noProducts = await callTool("create_order", { customer_id: 1, items: [{ product_id: 1, quantity: 1 }, { product_id: 77, quantity: 1 }, { product_id: 88, quantity: 1 }] });
    expect(noProducts.isError).toBe(true);
    expect(noProducts.content[0]!.text).toContain("there is no product 77, 88 in your company");

    expect(await counts(seeded.orgId)).toEqual(before);
  });

  it("treats another company's customer exactly like one that doesn't exist", async () => {
    // Customer 5 exists in the seeded company, not in the probe company.
    useToken(probe.token);
    const theirs = await callTool("create_order", { customer_id: 5, items: [{ product_id: 1, quantity: 1 }] });
    const nobody = await callTool("create_order", { customer_id: 999, items: [{ product_id: 1, quantity: 1 }] });
    expect(theirs.isError).toBe(true);
    expect(theirs.content[0]!.text.replace("5", "N")).toBe(nobody.content[0]!.text.replace("999", "N"));

    // And another company's product, the same way.
    const theirProduct = await callTool("create_order", { customer_id: 1, items: [{ product_id: 5, quantity: 1 }] });
    expect(theirProduct.content[0]!.text).toContain("there is no product 5 in your company");
    expect(await counts(probe.orgId)).toEqual({ orders: 1, lines: 1 });
  });

  it("stores nothing when a line fails half-way (one transaction)", async () => {
    const before = await counts(seeded.orgId);
    // Straight to saveOrder, past the tool's checks: the second line breaks
    // order_items' CHECK (quantity > 0) AFTER the order row was inserted, and
    // forTenant rolls the whole transaction back.
    await expect(
      forTenant(seeded, (c) =>
        saveOrder(c, seeded.orgId, { customerId: 1, orderDate: "2026-12-01", items: [{ productId: 1, quantity: 1 }, { productId: 2, quantity: 0 }] }),
      ),
    ).rejects.toThrow();
    expect(await counts(seeded.orgId)).toEqual(before);
  });

  it("gives orders saved at the same moment different, consecutive numbers", async () => {
    useToken(seeded.token);
    const { orders } = await counts(seeded.orgId);
    const results = await Promise.all(
      [1, 2, 3].map((n) => callTool("create_order", { customer_id: n, items: [{ product_id: n, quantity: 1 }] })),
    );
    for (const r of results) expect(r.isError, r.content[0]?.text).toBeFalsy();
    const ids = results.map((r) => r.structuredContent.order_id as number).sort((a, b) => a - b);
    expect(ids).toEqual([orders + 1, orders + 2, orders + 3]);
  });
});
