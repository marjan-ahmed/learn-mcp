import { scopeAppTool, writeScope } from "../scope";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { quote, untrustedResult } from "../untrusted";
import { publishEvents } from "../events/publish";
import { getTenant, tenantEnvelope } from "../tenant";
import { forTenant } from "../db/tenant";
import { saveOrder } from "../sales/create-order";
import { createOrderOutputSchema as outputSchema, EARLIEST_DATE, MAX_LINES, MAX_QUANTITY, todayUtc } from "../sales/create-order-schema";
import { ORDER_FORM_URI } from "../ui/widgets";
import { salesDbUnavailable, toolError } from "./errors";
import { writeLimit } from "./write-limit";

// The line and quantity limits (MAX_LINES, MAX_QUANTITY) live in
// sales/create-order-schema.ts, so the OrderForm widget stops at the same ones.
export { MAX_LINES, MAX_QUANTITY };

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
    .describe("The customer's id in the user's company. Use the id the user gave; for a name, find it in list_orders rows. Never guess one."),
  order_date: z.iso
    .date()
    .optional()
    .describe(`The order date, YYYY-MM-DD. Leave out for today (UTC). Can't be in the future or before ${EARLIEST_DATE}.`),
  items: z
    .array(
      z.strictObject({
        product_id: z.number().int().positive().describe("The product's id. Use the id the user gave; for a name, find it with find_products."),
        quantity: z.number().int().min(1).max(MAX_QUANTITY).describe(`How many units, 1 to ${MAX_QUANTITY}.`),
      }),
    )
    .min(1)
    .max(MAX_LINES)
    .describe(`The order lines, 1 to ${MAX_LINES}, each product at most once (add the quantities together instead of repeating a product). No prices: each line is charged the product's current catalog price.`),
});

export function registerCreateOrder(server: McpServer): void {
  // registerAppTool = registerTool plus the MCP Apps link (see list-orders.ts).
  // The OrderForm page shows the saved order as a receipt, and lets the user
  // record another one from inside the page (it calls create_order back
  // through the host, see widgets/order-form/OrderForm.tsx).
  const tool = registerAppTool(
    server,
    "create_order",
    {
      title: "Record a sales order",
      description:
        "Records a new sales order for one of the signed-in user's own customers: the customer, an optional date (default today) and the products with quantities. " +
        "Use it only when the user clearly asks to record, place, enter or add an order ('record an order for Amna Traders: 5 label printers'), and confirm the customer and lines with them first, because each call creates a new order (calling it twice records two orders). " +
        "If the user is still building the order over several messages ('start an order', 'add 3 more later'), use add_to_draft instead. " +
        "If the user gave the ids, don't look them up first: confirm the ids and quantities with the user and use them as given (an unknown id is refused and nothing is saved, and the result shows the names). If they gave names, look the customer up with find_customers and each product with find_products (in that order); never call list_orders or get_sales_summary to find an id (they open a table or chart on the user's screen), and never invent ids. " +
        "Each line is charged the product's current catalog price, copied onto the order, so later price changes never alter it; the order and all its lines are saved together or not at all. " +
        "Where the AI app can display it, the result appears as a receipt with a form beside it, so the user can record further orders themselves without asking you. " +
        "Don't use it to look at existing orders (list_orders) or to total sales (get_sales_summary). " +
        "Always uses the user's own company (it takes no company ID).",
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
      _meta: { ui: { resourceUri: ORDER_FORM_URI } },
    },
    async ({ customer_id, order_date, items }) => {
      const limited = await writeLimit("create_order");
      if (limited) return limited;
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
      const tenant = getTenant();

      let result;
      try {
        // One transaction for the company: forTenant commits the order and all
        // its lines together, or rolls everything back if anything fails.
        result = await forTenant(tenant, (client) =>
          saveOrder(client, tenant.orgId, {
            customerId: customer_id,
            orderDate: date,
            items: items.map((i) => ({ productId: i.product_id, quantity: i.quantity })),
            // Step 15: order.created (and sales.threshold_reached, if this
            // order crosses it) go into the outbox in this same transaction.
            events: { envelope: tenantEnvelope(tenant), orderCreated: true },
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
          `Nothing was saved: there is no customer ${customer_id} in your company. Look up the right customer_id in list_orders, then call create_order again.`,
        );
      }
      if (!result.ok) {
        return toolError(
          `Nothing was saved: there is no product ${result.productIds.join(", ")} in your company. Look up the right product_id with find_products, then call create_order again.`,
        );
      }

      // Committed: now announce the new outbox rows. This only puts a message
      // on the events queue; no subscriber is contacted while the user waits.
      await publishEvents(tenantEnvelope(tenant), result.eventIds);

      const o = result.order;
      const lines = o.lines.map((l) => `- ${l.quantity} x ${quote(l.product)} at ${l.unit_price.toFixed(2)} = ${l.line_total.toFixed(2)}`).join("\n");
      const text = `Saved order ${o.order_id} for ${quote(o.customer)} (${quote(o.city)}) on ${o.order_date}, total ${o.total.toFixed(2)}:\n${lines}`;

      // Step 16: names are stored text, quoted and marked as data (src/untrusted.ts).
      return untrustedResult(text, o, ["customer", "city", "lines[].product"]);
    },
  );
  // Step 16: the scope check, set after registration because
  // registerAppTool's config type has no scopeChallenge field (src/scope.ts).
  scopeAppTool(tool, writeScope());
}
