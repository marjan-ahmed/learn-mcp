import { z } from "zod";

// What create_order returns, and the limits on what it accepts, in one place:
// the tool validates against them, and the OrderForm widget imports the type
// and the two limits so its form can't offer what the server would refuse.
// Imports only Zod (see orders-schema.ts for why).

// Limits that keep one call sensible. An order with more lines than this is
// almost certainly a mistake or an import, and imports get their own tool later.
export const MAX_LINES = 50;
export const MAX_QUANTITY = 10_000;
export const EARLIEST_DATE = "2000-01-01";

// Today's date in UTC as YYYY-MM-DD, worked out in the Worker so the "future
// date" check and the default agree.
export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export const createOrderOutputSchema = z.object({
  order_id: z.number().int().describe("The new order's number in the company's own numbering (the next after its highest)."),
  order_date: z.string().describe("YYYY-MM-DD."),
  customer_id: z.number().int(),
  customer: z.string(),
  city: z.string(),
  lines: z.array(
    z.object({
      product_id: z.number().int(),
      product: z.string(),
      quantity: z.number().int(),
      unit_price: z.number().describe("The catalog price copied onto this order when it was saved."),
      line_total: z.number(),
    }),
  ),
  total: z.number().describe("Sum of the line totals, in the company's currency."),
});

export type CreatedOrder = z.infer<typeof createOrderOutputSchema>;
