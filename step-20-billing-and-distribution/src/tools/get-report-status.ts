import { readScope, scopeAppTool } from "../scope";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { TASK_STATUS_URI } from "../ui/widgets";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { untrustedResult } from "../untrusted";
import { forTenant } from "../db/tenant";
import type { SalesReport } from "../reports/steps";
import { getTenant } from "../tenant";
import { salesDbUnavailable, toolError } from "./errors";
import { withSpan } from "../observability";

// How a report run is going, and a short summary once it is built. It only
// reads, and only the caller's company's runs: any member of the company may
// look (the numbers are the same ones get_sales_summary shows them). Another
// company's run_id looks exactly like one that doesn't exist.
//
// The answer comes from the reports row, which the steps keep up to date.
// Workflows' own status doesn't name the current step, and the Free plan
// forgets a finished run after 3 days.

// How many products and customers the summary names. The full report stays in Neon.
const SUMMARY_TOP = 5;

const inputSchema = z.strictObject({
  run_id: z.uuid().describe("The run_id that start_sales_report returned."),
});

const money = z.object({ orders: z.number().int(), units: z.number().int(), revenue: z.number() });

const outputSchema = z.object({
  run_id: z.string(),
  year: z.number().int(),
  status: z.enum(["queued", "running", "ready", "awaiting_approval", "published", "refused", "failed", "cancelled"]),
  finished: z.boolean().describe("False while the report is still being built."),
  current_step: z.string().nullable().describe("The step the job is on, e.g. read-page-2."),
  error: z.string().nullable().describe("Why the run was refused or failed; null otherwise."),
  summary: z
    .object({
      totals: money,
      best_month: money.extend({ month: z.string() }).nullable(),
      top_products: z.array(z.object({ product: z.string(), units: z.number().int(), revenue: z.number() })),
      top_customers: z.array(z.object({ customer: z.string(), orders: z.number().int(), revenue: z.number() })),
    })
    .nullable()
    .describe("Present once the report is built."),
});

type Row = { year: number; status: z.infer<typeof outputSchema>["status"]; current_step: string | null; error: string | null; report: SalesReport | null };

export function summarize(report: SalesReport) {
  const best = [...report.months].sort((a, b) => b.revenue - a.revenue)[0];
  return {
    totals: report.totals,
    best_month: best ?? null,
    top_products: report.top_products.slice(0, SUMMARY_TOP).map(({ product, units, revenue }) => ({ product, units, revenue })),
    top_customers: report.top_customers.slice(0, SUMMARY_TOP).map(({ customer, orders, revenue }) => ({ customer, orders, revenue })),
  };
}

// For a run the row says is unfinished: did the instance die without writing why?
export async function diedSilently(runId: string): Promise<boolean> {
  try {
    const { status } = await withSpan("workflow.status", { "workflow.name": "sales-report", "workflow.instance_id": runId }, async () => (await env.SALES_REPORT.get(runId)).status());
    return status === "errored" || status === "terminated";
  } catch {
    // No answer from Workflows is not proof of anything.
    return false;
  }
}

export function registerGetReportStatus(server: McpServer): void {
  // Step 19: linked to a page (MCP Apps), so it goes through registerAppTool,
  // and its scope check is set after registration (src/scope.ts).
  const getTool = registerAppTool(
    server,
    "get_report_status",
    {
      title: "Check a sales report",
      description:
        "Shows how a report started with start_sales_report is going (the AI app can show it in the report panel, which keeps checking by itself): its status, the step it is on, any error, and once built a short summary (totals, best month, top products and customers). " +
        "Use it with the run_id from start_sales_report. If finished is false, tell the user it is still being built and check again later (wait at least 10 seconds between checks, and don't check in a tight loop). " +
        "Only reports of the signed-in user's company are shown; any other run_id answers 'not found'. It changes nothing.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
    },
    async ({ run_id }) => {
      const tenant = getTenant();
      let row: Row | undefined;
      try {
        row = await forTenant(tenant, async (client) => {
          const found = await client.query<Row>(
            "SELECT year, status, current_step, error, report FROM reports WHERE org_id = $1 AND report_id = $2",
            [tenant.orgId, run_id],
          );
          return found.rows[0];
        });
      } catch (err) {
        return salesDbUnavailable("get_report_status", err);
      }
      if (!row) {
        return toolError("No report with that run_id was found in your company. Check the run_id that start_sales_report returned.");
      }

      let { status, error } = row;
      if ((status === "queued" || status === "running") && (await diedSilently(run_id))) {
        status = "failed";
        error = "The background job stopped without finishing. Start the report again with start_sales_report.";
      }
      const finished = status !== "queued" && status !== "running";
      const summary = row.report ? summarize(row.report) : null;

      const text = summary
        ? `The ${row.year} report is ${status.replace("_", " ")}: ${summary.totals.orders} orders, revenue ${summary.totals.revenue}.`
        : finished
          ? `The ${row.year} report ${status === "refused" ? "was refused" : status === "cancelled" ? "was cancelled" : "failed"}. ${error ?? ""}`.trim()
          : `The ${row.year} report is ${status}${row.current_step ? `, on step ${row.current_step}` : ""}.`;
      // Step 16: the summary's product and customer names are stored text (src/untrusted.ts).
      return untrustedResult(text, { run_id, year: row.year, status, finished, current_step: row.current_step, error, summary }, [
        "summary.top_products[].product",
        "summary.top_customers[].customer",
      ]);
    },
  );
  scopeAppTool(getTool, readScope());
}
