import { describe, expect, it } from "vitest";
import { packOrders, parseOrderImport } from "../src/imports/csv";
import { BATCH_ROWS, MAX_IMPORT_ROWS } from "../src/imports/message";

// Pure tests: no database, no queue. They pin down what bulk_import_orders
// accepts before it saves or sends anything.

const HEADER = "order_ref,order_date,customer_id,product_id,quantity";
const csvOf = (...lines: string[]) => [HEADER, ...lines].join("\n");

describe("parseOrderImport: the file's shape", () => {
  it("groups lines that share an order_ref into one order and numbers rows like a spreadsheet", () => {
    const r = parseOrderImport(csvOf("A-1,2025-03-14,7,3,5", "A-1,2025-03-14,7,4,2", "A-2,2025-03-15,8,3,1"));
    expect(r).toMatchObject({ ok: true, rows: 3 });
    if (!r.ok) return;
    expect(r.orders.map((o) => [o.ref, o.rows.map((x) => x.rowNo)])).toEqual([
      ["A-1", [2, 3]],
      ["A-2", [4]],
    ]);
  });

  it("accepts CRLF, a BOM, quoted fields and blank lines", () => {
    const text = "﻿" + HEADER + '\r\n"A,1",2025-03-14,7,3,5\r\n\r\nA-2,2025-03-15,8,3,1\r\n';
    const r = parseOrderImport(text);
    expect(r).toMatchObject({ ok: true, rows: 2 });
    if (r.ok) expect(r.orders[0]!.ref).toBe("A,1");
  });

  it("refuses a wrong header and says what it should be", () => {
    const r = parseOrderImport("ref,date,customer,product,qty\nA,2025-01-01,1,1,1");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(HEADER);
  });

  it("refuses a row with the wrong number of columns, naming the row", () => {
    const r = parseOrderImport(csvOf("A-1,2025-03-14,7,3,5", "A-2,2025-03-14,7"));
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toMatch(/^Row 3 has 3 columns/);
  });

  it("refuses an empty import and an order with more than 50 lines", () => {
    expect(parseOrderImport(HEADER).ok).toBe(false);
    const big = Array.from({ length: 51 }, (_, i) => `BIG,2025-01-01,1,${i + 1},1`);
    const r = parseOrderImport(csvOf(...big));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('Order "BIG" has 51 lines');
  });

  it("refuses more than the row limit, and a file over the size limit", () => {
    const many = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `O${i},2025-01-01,1,1,1`);
    expect(parseOrderImport(csvOf(...many)).ok).toBe(false);
    expect(parseOrderImport(csvOf("x".repeat(250_000))).ok).toBe(false);
  });

  it("leaves bad VALUES for the consumer: a bad date or an unknown id still parses", () => {
    expect(parseOrderImport(csvOf("A-1,not-a-date,abc,3,-5")).ok).toBe(true);
  });
});

describe("packOrders: batches of up to 50 rows, never splitting an order", () => {
  const order = (ref: string, n: number) => ({
    ref,
    rows: Array.from({ length: n }, (_, i) => ({ rowNo: i + 2, orderDate: "2025-01-01", customerId: "1", productId: String(i + 1), quantity: "1" })),
  });

  it("fills a message up to 50 rows and starts the next one", () => {
    const batches = packOrders([order("a", 30), order("b", 20), order("c", 1)]);
    expect(batches.map((b) => b.map((o) => o.ref))).toEqual([["a", "b"], ["c"]]);
  });

  it("puts an order that doesn't fit in the next message instead of cutting it", () => {
    const batches = packOrders([order("a", 30), order("b", 30)]);
    expect(batches.map((b) => b.map((o) => o.ref))).toEqual([["a"], ["b"]]);
  });

  it("never exceeds the row limit and keeps every row", () => {
    const orders = Array.from({ length: 40 }, (_, i) => order(`o${i}`, (i % 7) + 1));
    const batches = packOrders(orders);
    for (const b of batches) expect(b.reduce((n, o) => n + o.rows.length, 0)).toBeLessThanOrEqual(BATCH_ROWS);
    expect(batches.flat().length).toBe(40);
  });
});
