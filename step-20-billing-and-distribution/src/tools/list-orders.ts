import { scopeAppTool, readScope } from "../scope";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { quote, untrustedResult } from "../untrusted";
import { getTenant } from "../tenant";
import { forTenant } from "../db/tenant";
import { decodeCursor, encodeCursor, LIST_ORDERS_SQL, type OrderFilters, type OrderRow } from "../sales/orders";
import { listOrdersOutputSchema as outputSchema, type ListOrdersOutput } from "../sales/orders-schema";
import { ON_SCREEN, ORDERS_TABLE_URI } from "../ui/widgets";
import { salesDbUnavailable, toolError } from "./errors";

// A page never holds more than this many orders, so one call always fits
// comfortably in the model's context; the model pages for more.
export const MAX_PAGE = 50;

// Step 16: strict, so an argument this tool doesn't have (a company ID, say)
// is refused instead of quietly dropped.
const inputSchema = z.strictObject({
  from: z.iso.date().optional().describe("First order date to include, YYYY-MM-DD. Leave out for no start limit."),
  to: z.iso.date().optional().describe("Last order date to include, YYYY-MM-DD. Leave out for no end limit."),
  customer_id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Only this customer's orders."),
  product_id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Only orders that include this product (the whole order is listed)."),
  limit: z.number().int().min(1).max(MAX_PAGE).default(20).describe(`Orders per page, 1 to ${MAX_PAGE}.`),
  cursor: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe("The nextCursor from the previous page, with the same filters. Leave out for the first page."),
});

export function registerListOrders(server: McpServer): void {
  // registerAppTool is registerTool plus the MCP Apps link: _meta.ui.resourceUri
  // tells a host that can show screens which page to render with the result
  // (it also writes the older "ui/resourceUri" key for hosts that still read
  // that). A host that can't show screens ignores _meta and uses the text.
  const tool = registerAppTool(
    server,
    "list_orders",
    {
      title: "Show my company's orders",
      description:
        "Shows the signed-in user's own company's orders as an interactive table (date, order number, customer, products, units, total), newest first, 20 rows by default and at most 50 per call. " +
        "Filters: a date range, a customer_id or a product_id. " +
        "Results are paged: when nextCursor is not null, passing it back with the same filters returns the next page. " +
        "Totals are in the company's currency. Read-only; it takes no company ID.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: ORDERS_TABLE_URI } },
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
      const tenant = getTenant();

      let rows: OrderRow[];
      try {
        const result = await forTenant(tenant, (client) =>
          client.query<OrderRow>(LIST_ORDERS_SQL, [
            tenant.orgId,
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
      const structuredContent: ListOrdersOutput = {
        orders,
        nextCursor,
        filters: { from: from ?? null, to: to ?? null, customer_id: customer_id ?? null, product_id: product_id ?? null },
      };

      // Step 16: names in the result are data, not instructions (src/untrusted.ts).
      return untrustedResult(`${summarize(orders, hasMore, Boolean(cursor), filters)}\n\n${ON_SCREEN("table")}`, structuredContent, ["orders[].customer", "orders[].city"]);
    },
  );
  // Step 16: the scope check, set after registration because
  // registerAppTool's config type has no scopeChallenge field (src/scope.ts).
  scopeAppTool(tool, readScope());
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
  // Step 16: customer and city are stored text, so they are quoted (src/untrusted.ts).
  const lines = orders.map((o) => `#${o.order_id} ${o.order_date} ${quote(o.customer)} (${quote(o.city)}): ${o.lines} products, ${o.units} units, ${o.total.toFixed(2)}`);
  const more = hasMore ? "\nMore orders exist: call list_orders again with nextCursor and the same filters." : "\nThat's the last page.";
  return `${orders.length} orders, newest first:\n${lines.join("\n")}${more}`;
}
