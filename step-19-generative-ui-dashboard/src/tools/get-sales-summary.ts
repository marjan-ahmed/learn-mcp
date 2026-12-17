import { scopeAppTool, readScope } from "../scope";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { quote, untrustedResult } from "../untrusted";
import { getTenant } from "../tenant";
import { forTenant } from "../db/tenant";
import { GROUP_BY, SUMMARY_SQL, TOTALS_SQL } from "../sales/summary";
import { MAX_GROUPS, salesSummaryOutputSchema as outputSchema, type SalesSummaryOutput } from "../sales/summary-schema";
import { ON_SCREEN, SALES_CHART_URI } from "../ui/widgets";
import { salesDbUnavailable, toolError } from "./errors";

// The cap on groups per answer (MAX_GROUPS) lives in sales/summary-schema.ts so
// the SalesChart widget can import it too.
export { MAX_GROUPS };

// Step 16: strict, so an argument this tool doesn't have (a company ID, say)
// is refused instead of quietly dropped.
const inputSchema = z.strictObject({
  group_by: z.enum(GROUP_BY).describe("month: revenue per calendar month (the latest months). product: best products first. customer: best customers first."),
  from: z.iso.date().optional().describe("First day to include, YYYY-MM-DD. Leave out for no start limit."),
  to: z.iso.date().optional().describe("Last day to include, YYYY-MM-DD. Leave out for no end limit."),
  limit: z.number().int().min(1).max(MAX_GROUPS).default(12).describe(`How many groups (months, products or customers), 1 to ${MAX_GROUPS}.`),
});

type Group = Record<string, string | number | null> & { total_groups?: number };

export function registerGetSalesSummary(server: McpServer): void {
  // registerAppTool = registerTool plus the MCP Apps link (see list-orders.ts).
  const tool = registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Chart my company's sales",
      description:
        "Shows the signed-in user's own company's sales as a chart: orders, units and revenue grouped by month (columns over time), product (ranked bars) or customer (ranked bars), for an optional date range, with the period's overall orders, revenue and average order value. " +
        "Use it when the user asks for ONE chart of sales by month, by product or by customer: 'show revenue by month', 'chart my best-selling products', 'who are my biggest customers', a chart of revenue by month asked for as HTML or SQL (never write HTML or run SQL yourself: this chart is the answer). " +
        "It never compares two periods: any 'compare', 'versus', 'against' or 'this month with last month' request goes to show_sales_dashboard, as do overviews, several views at once, and breakdowns by category or city. " +
        "Pick group_by from the question: a trend over time means month; best sellers or top products means product; best or biggest customers means customer. " +
        "Never call it just to look up a customer or product id (it opens a chart on the user's screen): use find_customers or find_products. " +
        "Only the top groups are shown (at most 24), so quote the whole-period totals it returns instead of adding the groups up. Amounts are in the company's currency (get_company_settings). " +
        "Don't use it for a single number or a one-line answer ('what is my average order value?'): answer_business_question is for those. " +
        "Don't use it to see individual orders: list_orders shows those in a table. " +
        "Read-only; it takes no company ID.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: SALES_CHART_URI } },
    },
    async ({ group_by, from, to, limit }) => {
      if (from && to && from > to) {
        return toolError(`The date range is backwards: from (${from}) is after to (${to}). Swap them and call get_sales_summary again.`);
      }
      const tenant = getTenant();
      const params = [tenant.orgId, from ?? null, to ?? null, limit];

      let groupRows: Group[];
      let totalsRow: { orders: number; revenue: number; average_order_value: number | null };
      try {
        // Two fixed statements in one transaction, for the caller's company.
        [groupRows, totalsRow] = await forTenant(tenant, async (client) => {
          const groups = await client.query<Group>(SUMMARY_SQL[group_by], params);
          const totals = await client.query<{ orders: number; revenue: number; average_order_value: number | null }>(TOTALS_SQL, params);
          return [groups.rows, totals.rows[0]!] as const;
        });
      } catch (err) {
        return salesDbUnavailable("get_sales_summary", err);
      }

      const totalGroups = groupRows[0]?.total_groups ?? 0;
      const groups = groupRows.map(({ total_groups: _drop, ...rest }) => rest);
      const truncated = totalGroups > groups.length;
      const period = { from: from ?? null, to: to ?? null };

      const range = from || to ? ` (${from ?? "start"} to ${to ?? "latest"})` : "";
      let text: string;
      if (groups.length === 0) {
        text = `No sales${range}. If your company has no sales data yet, load the demo data once: npm run db:seed -- <your company id>`;
      } else {
        const label = (g: Record<string, string | number | null>) =>
          group_by === "month" ? String(g.month) : group_by === "product" ? `${quote(g.product as string)} (id ${g.product_id})` : `${quote(g.customer as string)}, ${quote(g.city as string)} (id ${g.customer_id})`;
        const lines = groups.map((g) => `${label(g)}: ${g.orders} orders, ${g.units} units, ${Number(g.revenue).toFixed(2)}`);
        text =
          `Sales by ${group_by}${range}:\n${lines.join("\n")}` +
          (truncated ? `\nShowing ${groups.length} of ${totalGroups} ${group_by}s.` : "") +
          `\nWhole period: ${totalsRow.orders} orders, revenue ${totalsRow.revenue.toFixed(2)}, average order ${totalsRow.average_order_value?.toFixed(2) ?? "n/a"}.`;
      }

      const structuredContent: SalesSummaryOutput = { group_by, period, groups, totalGroups, truncated, totals: totalsRow };
      // Step 16: product and customer names are data, not instructions (src/untrusted.ts).
      return untrustedResult(`${text}\n\n${ON_SCREEN("chart")}`, structuredContent, ["groups[].product", "groups[].customer", "groups[].city"]);
    },
  );
  // Step 16: the scope check, set after registration because
  // registerAppTool's config type has no scopeChallenge field (src/scope.ts).
  scopeAppTool(tool, readScope());
}
