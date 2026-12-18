import { EARLIEST_DATE, MAX_QUANTITY, todayUtc } from "../sales/create-order-schema";
import type { ImportOrder } from "./message";

// Checks the VALUES of one order of an import, row by row (the tool already
// checked the file's shape). A bad value fails its row with a reason the user
// can act on; nothing here throws, because a bad row is never worth a retry.
//
// An order is all or nothing, as create_order is: if any line of an order is
// bad, the order is not imported, the bad rows say why, and the good rows of
// the same order say that another line stopped it.

export type RowResult = { rowNo: number; ok: boolean; orderId: number | null; reason: string | null };

export type ValidOrder = {
  ok: true;
  customerId: number;
  orderDate: string;
  items: { productId: number; quantity: number; rowNo: number }[];
};
export type InvalidOrder = { ok: false; results: RowResult[] };

const MAX_INT = 2_147_483_647;

const wholeNumber = (text: string, max: number): number | null => {
  if (!/^\d{1,10}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= max ? n : null;
};

function validDate(text: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "isn't a date like 2025-03-14";
  // Rejects 2025-02-30: a real date round-trips unchanged.
  if (new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) !== text) return "isn't a real date";
  if (text < EARLIEST_DATE) return `is before ${EARLIEST_DATE}`;
  if (text > todayUtc()) return "is in the future";
  return null;
}

export const failed = (rowNo: number, reason: string): RowResult => ({ rowNo, ok: false, orderId: null, reason: reason.slice(0, 300) });
export const imported = (rowNo: number, orderId: number): RowResult => ({ rowNo, ok: true, orderId, reason: null });

export function validateOrder(order: ImportOrder): ValidOrder | InvalidOrder {
  const own = new Map<number, string>(); // rowNo -> its own problem
  const items: ValidOrder["items"] = [];
  let customerId: number | null = null;
  let orderDate: string | null = null;
  let customerText: string | null = null;
  let dateText: string | null = null;

  for (const row of order.rows) {
    const customer = wholeNumber(row.customerId, MAX_INT);
    const product = wholeNumber(row.productId, MAX_INT);
    const quantity = wholeNumber(row.quantity, MAX_QUANTITY);
    const dateProblem = validDate(row.orderDate);
    if (dateProblem) own.set(row.rowNo, `order_date "${row.orderDate.slice(0, 20)}" ${dateProblem}.`);
    else if (customer === null) own.set(row.rowNo, `customer_id "${row.customerId.slice(0, 20)}" must be a whole number above 0.`);
    else if (product === null) own.set(row.rowNo, `product_id "${row.productId.slice(0, 20)}" must be a whole number above 0.`);
    else if (quantity === null) own.set(row.rowNo, `quantity "${row.quantity.slice(0, 20)}" must be a whole number from 1 to ${MAX_QUANTITY}.`);
    else if (customerText !== null && (row.customerId !== customerText || row.orderDate !== dateText)) {
      own.set(row.rowNo, `Order ${order.ref}: its lines must all have the same customer_id and order_date as its first line.`);
    } else if (items.some((i) => i.productId === product)) {
      own.set(row.rowNo, `Product ${product} appears twice in order ${order.ref}. Put it on one line with the quantities added together.`);
    } else {
      if (customerText === null) {
        customerText = row.customerId;
        dateText = row.orderDate;
        customerId = customer;
        orderDate = row.orderDate;
      }
      items.push({ productId: product, quantity, rowNo: row.rowNo });
    }
  }

  if (own.size === 0 && customerId !== null && orderDate !== null) return { ok: true, customerId, orderDate, items };

  const first = [...own.keys()][0]!;
  return {
    ok: false,
    results: order.rows.map((r) => failed(r.rowNo, own.get(r.rowNo) ?? `Not imported: order ${order.ref} has an invalid line (row ${first}), and an order is imported whole or not at all.`)),
  };
}
