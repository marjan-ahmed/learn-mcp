import { writeScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmationInputs } from "../confirm";
import { confirmReportShare, reportBilling } from "../billing/spend-confirm";
import { startReport } from "../reports/start";
import { getTenant } from "../tenant";
import { writeLimit } from "./write-limit";

// Starts a generate_sales_report run (src/reports/workflow.ts) and answers at
// once with its ID. It saves the report's row first, so get_report_status has
// something to show before the first step runs, then creates the instance with
// the same ID.

const inputSchema = z.strictObject({
  year: z.number().int().min(2000).max(2100).describe("The calendar year to report on, e.g. 2026."),
  // Step 20: the two-call confirmation for clients without elicitation, used
  // when the report would use a large share of the month's plan (src/confirm.ts).
  ...confirmationInputs,
});

const outputSchema = z.object({
  run_id: z.string().describe("Pass this to get_report_status to follow the report."),
  year: z.number().int(),
  already_running: z.boolean().describe("True if you had already started this year's report and it is still being built; no new run was created."),
});

export function registerStartSalesReport(server: McpServer): void {
  server.registerTool(
    "start_sales_report",
    {
      scopeChallenge: writeScope(),
      title: "Start a yearly sales report",
      description:
        "Starts building a full sales report for one calendar year of the user's company (totals by month, best products and best customers) as a background job, and returns a run_id at once. " +
        "Prefer generate_sales_report, the same job with the report panel on screen: use this one only if generate_sales_report has failed or isn't available. For a quick total or a chart, use get_sales_summary instead. " +
        "The report is not ready when this returns: tell the user it is running, then follow it with get_report_status. " +
        "If you already have a run for that year still being built, its run_id is returned instead of starting another. " +
        "Each report counts against the company's plan; when it would use a large share of the month's reports, the first call changes nothing and asks the person to type the year (a form, or a confirmation_token to send back with confirm_text).",
      inputSchema,
      outputSchema,
      annotations: {
        // It writes: a reports row and a background run.
        readOnlyHint: false,
        // It only adds; no existing data or report is changed.
        destructiveHint: false,
        // Once a run has finished, calling again starts a new one.
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ year, confirmation_token, confirm_text }, ctx) => {
      const limited = await writeLimit("start_sales_report");
      if (limited) return limited;
      const tenant = getTenant();
      // Step 20: a report that uses a large share of the plan's month asks first.
      const asked = await confirmReportShare(ctx, "start_sales_report", year, { confirmation_token, confirm_text });
      if (asked) return asked;
      const started = await startReport(tenant, year, reportBilling("start_sales_report"));
      if (!started.ok) return started.error;
      const { reportId, alreadyRunning } = started;

      return {
        content: [
          {
            type: "text",
            text: alreadyRunning
              ? `Your ${year} sales report is already being built (run ${reportId}). Follow it with get_report_status.`
              : `Started the ${year} sales report (run ${reportId}). It is built in the background; follow it with get_report_status.`,
          },
        ],
        structuredContent: { run_id: reportId, year, already_running: alreadyRunning },
      };
    },
  );
}
