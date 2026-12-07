import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getCaller } from "../auth/caller";
import { forTenant } from "../db/tenant";
import { GROUP_BY, SUMMARY_SQL, TOTALS_SQL } from "../sales/summary";
import { salesDbUnavailable, toolError } from "./errors";

// At most this many groups per answer: a summary, not a table dump.
export const MAX_GROUPS = 24;

const inputSchema = z.object({
  group_by: z.enum(GROUP_BY).describe("month: revenue per calendar month (the latest months). product: best products first. customer: best customers first."),
  from: z.iso.date().optional().describe("First day to include, YYYY-MM-DD. Leave out for no start limit."),
  to: z.iso.date().optional().describe("Last day to include, YYYY-MM-DD. Leave out for no end limit."),
  limit: z.number().int().min(1).max(MAX_GROUPS).default(12).describe(`How many groups (months, products or customers), 1 to ${MAX_GROUPS}.`),
});

const cell = z.union([z.string(), z.number(), z.null()]);
const outputSchema = z.object({
  group_by: z.enum(GROUP_BY),
  period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
  groups: z
    .array(z.record(z.string(), cell))
    .describe("month: oldest to newest. product and customer: highest revenue first, with the id to pass to list_orders."),
  totalGroups: z.number().int().describe("How many groups the period has in all."),
  truncated: z.boolean().describe("True when totalGroups is more than the groups shown."),
  totals: z.object({
    orders: z.number().int(),
    revenue: z.number(),
    average_order_value: z.number().nullable(),
  }).describe("For the whole period, not only the groups shown."),
});

type Group = Record<string, string | number | null> & { total_groups?: number };

export function registerGetSalesSummary(server: McpServer): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize my company's sales",
      description:
        "Totals the signed-in user's own company's sales, grouped by month, product or customer, for an optional date range: orders, units and revenue per group, plus the overall orders, revenue and average order value for the period. Product and customer groups come with their ids, which list_orders accepts as filters. Use it for 'how are sales going', trends, best products or best customers; use list_orders to see individual orders. Read-only; it takes no company ID.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ group_by, from, to, limit }) => {
      if (from && to && from > to) {
        return toolError(`The date range is backwards: from (${from}) is after to (${to}). Swap them and call get_sales_summary again.`);
      }
      const caller = getCaller();
      const params = [caller.orgId, from ?? null, to ?? null, limit];

      let groupRows: Group[];
      let totalsRow: { orders: number; revenue: number; average_order_value: number | null };
      try {
        // Two fixed statements in one transaction, for the caller's company.
        [groupRows, totalsRow] = await forTenant(caller, async (client) => {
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
          group_by === "month" ? String(g.month) : group_by === "product" ? `${g.product} (id ${g.product_id})` : `${g.customer}, ${g.city} (id ${g.customer_id})`;
        const lines = groups.map((g) => `${label(g)}: ${g.orders} orders, ${g.units} units, ${Number(g.revenue).toFixed(2)}`);
        text =
          `Sales by ${group_by}${range}:\n${lines.join("\n")}` +
          (truncated ? `\nShowing ${groups.length} of ${totalGroups} ${group_by}s.` : "") +
          `\nWhole period: ${totalsRow.orders} orders, revenue ${totalsRow.revenue.toFixed(2)}, average order ${totalsRow.average_order_value?.toFixed(2) ?? "n/a"}.`;
      }

      return {
        content: [{ type: "text", text }],
        structuredContent: { group_by, period, groups, totalGroups, truncated, totals: totalsRow },
      };
    },
  );
}
