import { MAX_CSV_BYTES, MAX_IMPORT_ROWS, BATCH_ROWS, CSV_COLUMNS, type ImportOrder, type ImportRow } from "./message";
import { MAX_LINES } from "../sales/create-order-schema";

// Reads the CSV text of a bulk order import and groups its rows into orders.
// It checks the SHAPE only (header, column count, sizes). Values are checked
// later, per row, by the queue consumer, so one bad date fails one row and not
// the whole import.
//
// Format: one line per order line. Lines that share an order_ref make one order.
//   order_ref,order_date,customer_id,product_id,quantity
//   INV-1,2025-03-14,7,3,5
//   INV-1,2025-03-14,7,4,2

export type ParsedImport = { ok: true; orders: ImportOrder[]; rows: number } | { ok: false; error: string };

const MAX_REF = 64;
const MAX_FIELD = 40;

// A small CSV reader: commas, double-quoted fields ("" is a quote), CRLF or LF.
function readRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      record.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

export function parseOrderImport(csv: string): ParsedImport {
  if (new TextEncoder().encode(csv).length > MAX_CSV_BYTES) {
    return { ok: false, error: `The CSV is larger than ${MAX_CSV_BYTES / 1000} KB. Split it into several imports, or ask the user for a smaller file.` };
  }
  const records = readRecords(csv.replace(/^﻿/, ""));
  const header = (records[0] ?? []).map((h) => h.trim().toLowerCase());
  if (header.join(",") !== CSV_COLUMNS.join(",")) {
    return { ok: false, error: `The first line must be exactly this header: ${CSV_COLUMNS.join(",")}. It was: ${header.join(",").slice(0, 120) || "(empty)"}.` };
  }

  const byRef = new Map<string, ImportRow[]>();
  let rows = 0;
  for (let i = 1; i < records.length; i++) {
    const rowNo = i + 1; // the header is row 1, as in a spreadsheet
    const r = records[i]!.map((v) => v.trim());
    if (r.every((v) => v === "")) continue; // a blank line
    if (r.length !== CSV_COLUMNS.length) {
      return { ok: false, error: `Row ${rowNo} has ${r.length} columns, but the header has ${CSV_COLUMNS.length}. Fix that row and import again; nothing was imported.` };
    }
    const [ref, orderDate, customerId, productId, quantity] = r as [string, string, string, string, string];
    if (ref === "" || ref.length > MAX_REF) {
      return { ok: false, error: `Row ${rowNo}: order_ref must be 1 to ${MAX_REF} characters. Nothing was imported.` };
    }
    if ([orderDate, customerId, productId, quantity].some((v) => v.length > MAX_FIELD)) {
      return { ok: false, error: `Row ${rowNo}: a value is longer than ${MAX_FIELD} characters. Nothing was imported.` };
    }
    rows++;
    if (rows > MAX_IMPORT_ROWS) {
      return { ok: false, error: `The CSV has more than ${MAX_IMPORT_ROWS} rows. Split it into imports of at most ${MAX_IMPORT_ROWS} rows (keep each order's lines together).` };
    }
    const list = byRef.get(ref) ?? [];
    list.push({ rowNo, orderDate, customerId, productId, quantity });
    byRef.set(ref, list);
  }
  if (rows === 0) return { ok: false, error: "The CSV has a header but no rows. Nothing was imported." };

  const orders: ImportOrder[] = [];
  for (const [ref, list] of byRef) {
    // An order can't have more lines than create_order allows, and packing
    // never splits an order across two messages.
    if (list.length > MAX_LINES) {
      return { ok: false, error: `Order "${ref}" has ${list.length} lines, but an order can have at most ${MAX_LINES}. Split it into two orders (two order_refs) and import again; nothing was imported.` };
    }
    orders.push({ ref, rows: list });
  }
  return { ok: true, orders, rows };
}

// Packs whole orders into messages of at most BATCH_ROWS rows. An order is
// never split, so one message holds complete orders and a retry repeats only those.
export function packOrders(orders: ImportOrder[]): ImportOrder[][] {
  const batches: ImportOrder[][] = [];
  let current: ImportOrder[] = [];
  let size = 0;
  for (const order of orders) {
    if (size > 0 && size + order.rows.length > BATCH_ROWS) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(order);
    size += order.rows.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
