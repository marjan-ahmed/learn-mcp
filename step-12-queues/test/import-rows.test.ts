import { describe, expect, it } from "vitest";
import { validateOrder } from "../src/imports/rows";
import { todayUtc } from "../src/sales/create-order-schema";

// Pure tests: what the queue consumer accepts for one order, before it touches
// the database.

const row = (rowNo: number, over: Partial<{ orderDate: string; customerId: string; productId: string; quantity: string }> = {}) => ({
  rowNo,
  orderDate: "2025-03-14",
  customerId: "7",
  productId: String(rowNo),
  quantity: "5",
  ...over,
});

describe("validateOrder", () => {
  it("accepts a good order and turns the text into numbers", () => {
    const r = validateOrder({ ref: "A-1", rows: [row(2), row(3, { quantity: "2" })] });
    expect(r).toEqual({
      ok: true,
      customerId: 7,
      orderDate: "2025-03-14",
      items: [
        { productId: 2, quantity: 5, rowNo: 2 },
        { productId: 3, quantity: 2, rowNo: 3 },
      ],
    });
  });

  it.each([
    ["a date that isn't one", { orderDate: "14/03/2025" }, /order_date "14\/03\/2025" isn't a date/],
    ["a date that doesn't exist", { orderDate: "2025-02-30" }, /isn't a real date/],
    ["a date in the future", { orderDate: "2999-01-01" }, /in the future/],
    ["a date before 2000", { orderDate: "1999-12-31" }, /before 2000-01-01/],
    ["a customer that isn't a number", { customerId: "abc" }, /customer_id "abc"/],
    ["a zero quantity", { quantity: "0" }, /quantity "0"/],
    ["a negative quantity", { quantity: "-5" }, /quantity "-5"/],
    ["a quantity with a decimal", { quantity: "1.5" }, /quantity "1.5"/],
    ["a quantity over the limit", { quantity: "10001" }, /quantity "10001"/],
  ])("fails the row for %s, and the whole order with it", (_name, over, reason) => {
    const r = validateOrder({ ref: "A-1", rows: [row(2), row(3, over)] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.results.map((x) => x.ok)).toEqual([false, false]);
    expect(r.results[1]!.reason).toMatch(reason);
    // The good row says why it wasn't imported, and names the bad row.
    expect(r.results[0]!.reason).toContain("invalid line (row 3)");
  });

  it("accepts today's date", () => {
    expect(validateOrder({ ref: "A", rows: [row(2, { orderDate: todayUtc() })] }).ok).toBe(true);
  });

  it("refuses lines that disagree on customer or date", () => {
    const r = validateOrder({ ref: "A-1", rows: [row(2), row(3, { customerId: "8" })] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.results[1]!.reason).toContain("same customer_id and order_date");
  });

  it("refuses the same product twice and says how to fix it", () => {
    const r = validateOrder({ ref: "A-1", rows: [row(2, { productId: "4" }), row(3, { productId: "4" })] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.results[1]!.reason).toContain("Put it on one line");
  });

  it("keeps every reason short enough for the table's 300-character limit", () => {
    const r = validateOrder({ ref: "x".repeat(64), rows: [row(2, { orderDate: "z".repeat(40) })] });
    if (!r.ok) for (const x of r.results) expect(x.reason!.length).toBeLessThanOrEqual(300);
  });
});
