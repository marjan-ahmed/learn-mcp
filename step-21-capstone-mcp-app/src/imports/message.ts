import { z } from "zod";
import { TenantEnvelopeSchema } from "../tenant/envelope";

// What bulk_import_orders puts on the order-imports queue, and what the queue
// consumer (prompt 5) reads back. One place, so the producer and the consumer
// can't drift apart.
//
// The rows travel as the TEXT the user's CSV held. The tool only checks the
// shape of the file (the header, the column count, how many rows); whether a
// date is a date or a customer exists is the consumer's job, row by row, so a
// bad value becomes a failed row with a reason instead of a refused import.

// Rows per message. Cloudflare's limit is 128 KB a message; 50 rows is about
// 4 KB, so this is about keeping a retry small, not about the limit.
export const BATCH_ROWS = 50;
// The most one import may hold. The CSV text passes through the model's
// context, so it stays small (the file-upload extension would lift this).
export const MAX_IMPORT_ROWS = 2000;
export const MAX_CSV_BYTES = 200_000;
// Cloudflare accepts 100 messages and 256 KB per sendBatch call; we send 20 at a time.
export const SEND_CHUNK = 20;

export const CSV_COLUMNS = ["order_ref", "order_date", "customer_id", "product_id", "quantity"] as const;

export const ImportRowSchema = z.object({
  // The row's number in the CSV (the header is row 1), so a failure can say
  // "row 17" in the user's own spreadsheet.
  rowNo: z.number().int().min(2),
  orderDate: z.string().max(40),
  customerId: z.string().max(40),
  productId: z.string().max(40),
  quantity: z.string().max(40),
});

export const ImportOrderSchema = z.object({
  // The CSV's order_ref: rows that share it are the lines of one order.
  ref: z.string().min(1).max(64),
  rows: z.array(ImportRowSchema).min(1),
});

export const ImportBatchSchema = z.object({
  v: z.literal(1),
  // Who the work is for: from the verified token, never from the CSV.
  envelope: TenantEnvelopeSchema,
  importId: z.uuid(),
  // 1-based; with importId and the row numbers it identifies this message's
  // work, which is what makes a redelivered message safe.
  batchNo: z.number().int().min(1),
  orders: z.array(ImportOrderSchema).min(1),
});

export type ImportRow = z.infer<typeof ImportRowSchema>;
export type ImportOrder = z.infer<typeof ImportOrderSchema>;
export type ImportBatch = z.infer<typeof ImportBatchSchema>;
