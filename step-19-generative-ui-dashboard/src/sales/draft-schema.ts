import { z } from "zod";

// What add_to_draft and view_draft return: the signed-in user's draft order,
// with names and today's prices. Here, not in the tool, so the order form
// widget can import the type (type-only, ARCHITECTURE.md R4b) and show a draft.
export const draftOutputSchema = z.object({
  status: z
    .enum(["empty", "open", "unfinished_submit"])
    .describe("unfinished_submit: a submit didn't finish. Call submit_draft again (it can't create a second order)."),
  customer: z.object({ customer_id: z.number().int(), name: z.string(), city: z.string() }).nullable(),
  lines: z.array(
    z.object({
      product_id: z.number().int(),
      product: z.string(),
      quantity: z.number().int(),
      unit_price: z.number().describe("Today's catalog price. The order copies the price when it is submitted."),
      line_total: z.number(),
    }),
  ),
  total: z.number(),
});
export type DraftView = z.infer<typeof draftOutputSchema>;
