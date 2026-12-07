import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getCaller } from "../auth/caller";
import { forTenant } from "../db/tenant";
import { decodeCursor, encodeCursor, LIST_ORDERS_SQL, type OrderFilters, type OrderRow } from "../sales/orders";
import { salesDbUnavailable, toolError } from "./errors";

// A page never holds more than this many orders, so one call always fits
// comfortably in the model's context; the model pages for more.
export const MAX_PAGE = 50;

const inputSchema = z.object({
  from: z.iso.date().optional().describe("First order date to include, YYYY-MM-DD. Leave out for no start limit."),
  to: z.iso.date().optional().describe("Last order date to include, YYYY-MM-DD. Leave out for no end limit."),
  customer_id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Only this customer's orders. Ids come from earlier list_orders rows or from get_sales_summary grouped by customer."),
  product_id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Only orders that include this product (the whole order is listed). Ids come from get_sales_summary grouped by product."),
  limit: z.number().int().min(1).max(MAX_PAGE).default(20).describe(`Orders per page, 1 to ${MAX_PAGE}.`),
  cursor: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe("To get the next page, pass nextCursor from the previous list_orders call, with the same filters. Leave out for the first page."),
});

const orderSchema = z.object({
  order_id: z.number().int(),
  order_date: z.string().describe("YYYY-MM-DD"),
  customer_id: z.number().int(),
  customer: z.string(),
  city: z.string(),
  lines: z.number().int().describe("How many different products are on the order."),
  units: z.number().int(),
  total: z.number().describe("quantity x the unit price charged, summed, rounded to 2 decimals."),
});

const outputSchema = z.object({
  orders: z.array(orderSchema).describe("Newest first (by order date, then order id)."),
  nextCursor: z.string().nullable().describe("Pass as cursor to get the next page; null when this is the last page."),
  filters: z.object({
    from: z.string().nullable(),
    to: z.string().nullable(),
    customer_id: z.number().int().nullable(),
    product_id: z.number().int().nullable(),
  }),
});

export function registerListOrders(server: McpServer): void {
  server.registerTool(
    "list_orders",
    {
      title: "List my company's orders",
      description:
        "Lists the signed-in user's own company's orders, newest first, one page at a time (default 20, at most 50). Each order shows its date, customer, number of products, units and total. Filter by a date range, a customer_id or a product_id. When nextCursor is not null there are more orders: call list_orders again with that cursor and the same filters. Use it when the user wants to see, browse or check individual orders; for totals by month, product or customer use get_sales_summary instead. Read-only; it takes no company ID.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ from, to, customer_id, product_id, limit, cursor }) => {
      if (from && to && from > to) {
        return toolError(`The date range is backwards: from (${from}) is after to (${to}). Swap them and call list_orders again.`);
      }
      const filters: OrderFilters = { from, to, customer_id, product_id };

      let after: { d: string; id: number } | null = null;
      if (cursor) {
        const decoded = decodeCursor(cursor, filters);
        if ("problem" in decoded) {
          return toolError(
            decoded.problem === "other_filters"
              ? "That cursor belongs to a list_orders call with different filters. Use the same from, to, customer_id and product_id as the call that returned it, or leave cursor out to start again from the first page."
              : "That cursor isn't one list_orders gave out. Pass nextCursor exactly as it was returned, or leave cursor out to start from the first page.",
          );
        }
        after = { d: decoded.d, id: decoded.id };
      }

      // The company comes from the verified token, never from the arguments.
      const caller = getCaller();

      let rows: OrderRow[];
      try {
        const result = await forTenant(caller, (client) =>
          client.query<OrderRow>(LIST_ORDERS_SQL, [
            caller.orgId,
            from ?? null,
            to ?? null,
            customer_id ?? null,
            product_id ?? null,
            after?.d ?? null,
            after?.id ?? null,
            limit + 1,
          ]),
        );
        rows = result.rows;
      } catch (err) {
        return salesDbUnavailable("list_orders", err);
      }

      const orders = rows.slice(0, limit);
      const hasMore = rows.length > limit;
      const nextCursor = hasMore ? encodeCursor(orders[orders.length - 1]!, filters) : null;
      const structuredContent = {
        orders,
        nextCursor,
        filters: { from: from ?? null, to: to ?? null, customer_id: customer_id ?? null, product_id: product_id ?? null },
      };

      return { content: [{ type: "text", text: summarize(orders, hasMore, Boolean(cursor), filters) }], structuredContent };
    },
  );
}

// One short line per order: readable on its own, and small.
function summarize(orders: OrderRow[], hasMore: boolean, isLaterPage: boolean, f: OrderFilters): string {
  if (orders.length === 0) {
    const filtered = f.from || f.to || f.customer_id || f.product_id;
    if (isLaterPage) return "No more orders.";
    return filtered
      ? "No orders match these filters."
      : "Your company has no orders yet. To load the demo sales data, run once in the step folder: npm run db:seed -- <your company id>";
  }
  const lines = orders.map((o) => `#${o.order_id} ${o.order_date} ${o.customer} (${o.city}): ${o.lines} products, ${o.units} units, ${o.total.toFixed(2)}`);
  const more = hasMore ? "\nMore orders exist: call list_orders again with nextCursor and the same filters." : "\nThat's the last page.";
  return `${orders.length} orders, newest first:\n${lines.join("\n")}${more}`;
}
