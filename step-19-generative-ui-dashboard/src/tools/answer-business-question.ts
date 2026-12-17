import { readScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { quote, untrustedResult } from "../untrusted";
import { getTenant } from "../tenant";
import { forTenant } from "../db/tenant";
import { QUESTION_NAMES, QUESTIONS } from "../sales/questions";
import { salesDbUnavailable, toolError } from "./errors";

// No question returns more rows than this, so an answer always fits easily in
// the model's context (book lesson 17.4: keep responses small).
export const MAX_ROWS = 20;

// Step 16: strict, so an argument this tool doesn't have (a company ID, say)
// is refused instead of quietly dropped.
const inputSchema = z.strictObject({
  // The model picks a NAME. The SQL behind each name is fixed in
  // src/sales/questions.ts; there is no field that could carry SQL.
  question: z
    .enum(QUESTION_NAMES)
    .describe(
      "Which question to answer: monthly_revenue, top_products, top_customers, revenue_by_category, revenue_by_city, average_order_value, orders_per_customer, slow_moving_products (fewest units, including products that sold none), inactive_customers (no order in the period; by default the 90 days up to the latest order) or largest_orders.",
    ),
  from: z.iso.date().optional().describe("First day to include, YYYY-MM-DD. Leave out for no start limit."),
  to: z.iso.date().optional().describe("Last day to include, YYYY-MM-DD. Leave out for no end limit."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_ROWS)
    .default(10)
    .describe(`For ranked questions (top_*, slow_moving_products, inactive_customers, largest_orders, orders_per_customer): how many rows, 1 to ${MAX_ROWS}.`),
});

const cell = z.union([z.string(), z.number(), z.null()]);
const outputSchema = z.object({
  question: z.enum(QUESTION_NAMES),
  summary: z.string().describe("What the question measures."),
  period: z.object({
    from: z.string().nullable().describe("YYYY-MM-DD, or null for no start limit."),
    to: z.string().nullable().describe("YYYY-MM-DD, or null for no end limit."),
  }),
  columns: z.array(z.string()),
  rows: z.array(z.record(z.string(), cell)).describe("Dates are YYYY-MM-DD text; money is in the company's currency, rounded to 2 decimals."),
  truncated: z.boolean().describe(`True when there were more than ${MAX_ROWS} rows; narrow the date range to see the rest.`),
});

export function registerAnswerBusinessQuestion(server: McpServer): void {
  server.registerTool(
    "answer_business_question",
    {
      scopeChallenge: readScope(),
      title: "Answer a sales question about my company",
      description:
        "Answers one of ten named sales questions (revenue by month, best products, best customers, revenue by category or city, average order value, how often customers order, slow-moving products, inactive customers, largest orders) from the signed-in user's own company's data, optionally for a date range, as a short answer in words. " +
        "Use it only when the user wants a single number or a one-line answer in words: 'what is my average order value?', 'which city brings in the most revenue? one line', 'just the number'. Pick the closest question and say which you used. " +
        "Never use it for slow-moving products, inactive or quiet customers, or comparisons between periods: those go on show_sales_dashboard. " +
        "Anything to look at goes on screen instead: lists, rankings, breakdowns ('where do our sales come from', 'revenue by city'), comparisons, overviews and 'show me' requests use show_sales_dashboard, and one chart of sales by month, product or customer uses get_sales_summary. " +
        "For individual orders use list_orders. " +
        "If none of the ten questions fits, tell the user which questions are available rather than guessing. " +
        "It never accepts SQL, reads only, and always uses the user's own company (it takes no company ID).",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question, from, to, limit }) => {
      if (from && to && from > to) {
        return toolError(`The date range is backwards: from (${from}) is after to (${to}). Swap them and call answer_business_question again.`);
      }

      // The company comes from the verified token, never from the arguments.
      const tenant = getTenant();
      const { summary, sql } = QUESTIONS[question];

      let result;
      try {
        // Values travel separately from the SQL text ($1..$4), so nothing in
        // them can change what the statement does. forTenant sets the company
        // for row-level security; $1 names it again in the query itself.
        result = await forTenant(tenant, (client) => client.query(sql, [tenant.orgId, from ?? null, to ?? null, limit]));
      } catch (err) {
        return salesDbUnavailable("answer_business_question", err);
      }

      const columns = result.fields.map((f) => f.name);
      const allRows = result.rows as Record<string, string | number | null>[];
      const rows = allRows.slice(0, MAX_ROWS);
      const truncated = allRows.length > MAX_ROWS;
      const period = { from: from ?? null, to: to ?? null };

      const range = from || to ? ` (${from ?? "start"} to ${to ?? "latest"})` : "";
      const text =
        rows.length === 0
          ? `${summary}${range}: no rows. If your company has no sales data yet, it needs seeding first (npm run db:seed -- <your company id>).`
          : `${summary}${range}:\n${toTable(columns, rows)}${truncated ? `\nShowing the first ${MAX_ROWS} rows; narrow the date range to see the rest.` : ""}`;

      return untrustedResult(text, { question, summary, period, columns, rows, truncated }, ["rows[] (text cells)"]);
    },
  );
}

// A small Markdown table, so the text answer is readable on its own.
function toTable(columns: string[], rows: Record<string, string | number | null>[]): string {
  const header = `| ${columns.join(" | ")} |\n| ${columns.map(() => "---").join(" | ")} |`;
  // Step 16: a text cell (a customer or product name) is stored text: quoted, so
  // it can't break the table or pose as the server's words (src/untrusted.ts).
  const cell = (v: unknown) => (typeof v === "string" ? quote(v) : String(v ?? ""));
  const body = rows.map((r) => `| ${columns.map((c) => cell(r[c])).join(" | ")} |`).join("\n");
  return `${header}\n${body}`;
}
