import { z } from "zod";

// What get_sales_summary returns, in one place: the tool validates its result
// against this schema, and the SalesChart widget imports the TypeScript type
// (type-only, so no Zod reaches the widget bundle). Like orders-schema.ts, it
// imports only Zod, so the widget's TypeScript project can read it safely.

export const GROUP_BY = ["month", "product", "customer"] as const;
export type GroupBy = (typeof GROUP_BY)[number];

// At most this many groups per answer: a summary, not a table dump.
export const MAX_GROUPS = 24;

const cell = z.union([z.string(), z.number(), z.null()]);

export const salesSummaryOutputSchema = z.object({
  group_by: z.enum(GROUP_BY),
  period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
  groups: z
    .array(z.record(z.string(), cell))
    .describe("month: oldest to newest. product and customer: highest revenue first, with the id to pass to list_orders."),
  totalGroups: z.number().int().describe("How many groups the period has in all."),
  truncated: z.boolean().describe("True when totalGroups is more than the groups shown."),
  totals: z
    .object({
      orders: z.number().int(),
      revenue: z.number(),
      average_order_value: z.number().nullable(),
    })
    .describe("For the whole period, not only the groups shown."),
});

export type SalesSummaryOutput = z.infer<typeof salesSummaryOutputSchema>;
