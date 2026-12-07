import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getCaller } from "../auth/caller";
import { forTenant } from "../db/tenant";
import { saveOrder } from "../sales/create-order";
import { salesDbUnavailable, toolError } from "./errors";

// Limits that keep one call sensible. An order with more lines than this is
// almost certainly a mistake or an import, and imports get their own tool later.
export const MAX_LINES = 50;
export const MAX_QUANTITY = 10_000;
const EARLIEST_DATE = "2000-01-01";

// Strict input: every field required except the date, whole positive numbers
// only, and unknown fields REFUSED (z.strictObject), so a call that tries to
// send a price or a company fails loudly instead of being quietly ignored.
// The price is copied from the catalog by the database; the company comes
// from the verified token.
const inputSchema = z.strictObject({
  customer_id: z
    .number()
    .int()
    .positive()
    .describe("The customer's id in the user's company. Find it with get_sales_summary (group_by customer) or list_orders; never guess one."),
  order_date: z.iso
    .date()
    .optional()
    .describe(`The order date, YYYY-MM-DD. Leave out for today (UTC). Can't be in the future or before ${EARLIEST_DATE}.`),
  items: z
    .array(
      z.strictObject({
        product_id: z.number().int().positive().describe("The product's id. Find it with get_sales_summary (group_by product)."),
        quantity: z.number().int().min(1).max(MAX_QUANTITY).describe(`How many units, 1 to ${MAX_QUANTITY}.`),
      }),
    )
    .min(1)
    .max(MAX_LINES)
    .describe(`The order lines, 1 to ${MAX_LINES}, each product at most once (add the quantities together instead of repeating a product). No prices: each line is charged the product's current catalog price.`),
});

const outputSchema = z.object({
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

// Today's date in UTC as YYYY-MM-DD, worked out in the Worker so the "future
// date" check and the default agree.
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function registerCreateOrder(server: McpServer): void {
  server.registerTool(
    "create_order",
    {
      title: "Create a sales order",
      description:
        "Records a new sales order for one of the signed-in user's own customers: the customer, an optional date (default today) and the products with quantities. Each line is charged the product's current catalog price, copied onto the order, so later price changes never alter it. The order and all its lines are saved together or not at all. Use it only when the user clearly asks to record or place an order, and confirm the customer and lines with them first, because each call creates a new order (calling it twice records two orders). Look up customer and product ids with get_sales_summary or list_orders; never invent them. Always uses the user's own company (it takes no company ID).",
      inputSchema,
      outputSchema,
      annotations: {
        // It writes, so hosts may ask the user before running it.
        readOnlyHint: false,
        // It only adds a new order; it never changes or deletes existing data.
        destructiveHint: false,
        // A repeat call adds a second order, so it is NOT safe to retry blindly.
        idempotentHint: false,
        // It touches only this server's own database.
        openWorldHint: false,
      },
    },
    async ({ customer_id, order_date, items }) => {
      // Checks Zod can't express on its own. Each error says what to change, so
      // the model can fix the call and try again (nothing was saved).
      const linesPerProduct = new Map<number, number>();
      for (const i of items) linesPerProduct.set(i.product_id, (linesPerProduct.get(i.product_id) ?? 0) + 1);
      const repeated = [...linesPerProduct].filter(([, n]) => n > 1).map(([id]) => id);
      if (repeated.length > 0) {
        return toolError(
          `Nothing was saved: product ${repeated.join(", ")} appears on more than one line. Put each product on one line with the quantities added together, then call create_order again.`,
        );
      }

      const today = todayUtc();
      const date = order_date ?? today;
      if (date > today) {
        return toolError(`Nothing was saved: the order date ${date} is in the future (today is ${today} UTC). Use today's date or an earlier one, or leave order_date out.`);
      }
      if (date < EARLIEST_DATE) {
        return toolError(`Nothing was saved: the order date ${date} is before ${EARLIEST_DATE}. Check the date with the user and call create_order again.`);
      }

      // The company comes from the verified token, never from the arguments.
      const caller = getCaller();

      let result;
      try {
        // One transaction for the company: forTenant commits the order and all
        // its lines together, or rolls everything back if anything fails.
        result = await forTenant(caller, (client) =>
          saveOrder(client, caller.orgId, {
            customerId: customer_id,
            orderDate: date,
            items: items.map((i) => ({ productId: i.product_id, quantity: i.quantity })),
          }),
        );
      } catch (err) {
        // forTenant rolled back, so this is true even for a failure half-way.
        return salesDbUnavailable("create_order", err);
      }

      // Same words for an id that doesn't exist and an id of another company,
      // so the answer never reveals what other companies have.
      if (!result.ok && result.problem === "customer_not_found") {
        return toolError(
          `Nothing was saved: there is no customer ${customer_id} in your company. Look up the right customer_id with get_sales_summary (group_by customer) or list_orders, then call create_order again.`,
        );
      }
      if (!result.ok) {
        return toolError(
          `Nothing was saved: there is no product ${result.productIds.join(", ")} in your company. Look up the right product_id with get_sales_summary (group_by product), then call create_order again.`,
        );
      }

      const o = result.order;
      const lines = o.lines.map((l) => `- ${l.quantity} x ${l.product} at ${l.unit_price.toFixed(2)} = ${l.line_total.toFixed(2)}`).join("\n");
      const text = `Saved order ${o.order_id} for ${o.customer} (${o.city}) on ${o.order_date}, total ${o.total.toFixed(2)}:\n${lines}`;

      return { content: [{ type: "text", text }], structuredContent: o };
    },
  );
}
