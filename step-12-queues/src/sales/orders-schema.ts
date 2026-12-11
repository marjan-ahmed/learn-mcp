import { z } from "zod";

// What list_orders returns, in one place. The tool validates its result
// against this schema, and the OrdersTable widget imports the TypeScript type
// (type-only, so no Zod ends up in the widget bundle). Change a field here and
// both sides fail to type-check until they agree.
//
// This file imports only Zod, never the database or the Worker runtime, so the
// widget's TypeScript project (DOM types, no Worker types) can read it safely.

export const orderSchema = z.object({
  order_id: z.number().int(),
  order_date: z.string().describe("YYYY-MM-DD"),
  customer_id: z.number().int(),
  customer: z.string(),
  city: z.string(),
  lines: z.number().int().describe("How many different products are on the order."),
  units: z.number().int(),
  total: z.number().describe("quantity x the unit price charged, summed, rounded to 2 decimals."),
});

export const listOrdersOutputSchema = z.object({
  orders: z.array(orderSchema).describe("Newest first (by order date, then order id)."),
  nextCursor: z.string().nullable().describe("Pass as cursor to get the next page; null when this is the last page."),
  filters: z.object({
    from: z.string().nullable(),
    to: z.string().nullable(),
    customer_id: z.number().int().nullable(),
    product_id: z.number().int().nullable(),
  }),
});

export type ListOrdersOutput = z.infer<typeof listOrdersOutputSchema>;
export type ListedOrder = z.infer<typeof orderSchema>;
