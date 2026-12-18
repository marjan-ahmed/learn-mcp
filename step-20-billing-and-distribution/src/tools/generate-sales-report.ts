import { scopeAppTool, writeScope } from "../scope";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { confirmationInputs } from "../confirm";
import { confirmReportShare, reportBilling } from "../billing/spend-confirm";
import { startReport } from "../reports/start";
import { clientSupportsTasks } from "../tasks";
import { getTenant } from "../tenant";
import { TASK_STATUS_URI } from "../ui/widgets";
import { writeLimit } from "./write-limit";

// generate_sales_report: the same report run as start_sales_report, offered as
// an MCP task. A client that declared the Tasks extension gets a task handle
// back at once and follows it with tasks/get; any other client gets the same
// answer start_sales_report gives and follows it with get_report_status. So no
// client is left without a way to watch the run.

const inputSchema = z.strictObject({
  year: z.number().int().min(2000).max(2100).describe("The calendar year to report on, e.g. 2026."),
  // Step 20: the two-call confirmation for clients without elicitation, used
  // when the report would use a large share of the month's plan (src/confirm.ts).
  ...confirmationInputs,
});

const outputSchema = z.object({
  run_id: z.string().describe("Pass this to get_report_status to follow the report (clients without Tasks support)."),
  year: z.number().int(),
  already_running: z.boolean(),
});

export function registerGenerateSalesReport(server: McpServer): void {
  // registerAppTool = registerTool plus the MCP Apps link (the TaskStatus widget).
  const tool = registerAppTool(
    server,
    "generate_sales_report",
    {
      title: "Generate a yearly sales report (a task)",
      description:
        "Builds a full sales report for one calendar year of the user's company (totals by month, best products and best customers) as a long-running task. " +
        "Use it when the user asks for a yearly or year-end report to be produced and saved (not start_sales_report, which is only its fallback); for a quick total or a chart, use get_sales_summary instead. " +
        "It returns at once: with Tasks support the result is a task you follow with tasks/get (an admin's approval to publish arrives as a question on the task); " +
        "without it you get a run_id to follow with get_report_status. The report is not ready when this returns, so tell the user it is running. " +
        "If you already have a run for that year still being built, that run is returned instead of starting another. " +
        "Each report counts against the company's plan; when it would use a large share of the month's reports, the first call changes nothing and asks the person to type the year (a form, or a confirmation_token to send back with confirm_text).",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
    },
    async ({ year, confirmation_token, confirm_text }, ctx) => {
      const limited = await writeLimit("generate_sales_report");
      if (limited) return limited;
      const tenant = getTenant();
      // Step 20: a report that uses a large share of the plan's month asks first.
      const asked = await confirmReportShare(ctx, "generate_sales_report", year, { confirmation_token, confirm_text });
      if (asked) return asked;
      const started = await startReport(tenant, year, reportBilling("generate_sales_report"));
      if (!started.ok) return started.error;
      const { reportId, alreadyRunning } = started;

      if (clientSupportsTasks(ctx)) {
        const now = new Date().toISOString();
        // A flat CreateTaskResult (the extension's schema). The task already
        // exists: startReport saved its row before this answer goes out.
        // content and structuredContent ride along because the SDK checks every
        // tool answer against the output schema, and the widget reads run_id
        // from structuredContent; a client that understands tasks reads
        // resultType and the task fields and ignores them.
        return {
          content: [{ type: "text", text: `${alreadyRunning ? "Your" : "Started the"} ${year} sales report${alreadyRunning ? " is already being built" : ""} as task ${reportId}. Follow it with tasks/get.` }],
          structuredContent: { run_id: reportId, year, already_running: alreadyRunning },
          resultType: "task",
          taskId: reportId,
          status: "working",
          statusMessage: alreadyRunning ? "Already being built." : "Started.",
          createdAt: now,
          lastUpdatedAt: now,
          ttlMs: null,
          pollIntervalMs: 5_000,
        } as unknown as CallToolResult;
      }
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
  // Step 16: the scope check, set after registration because
  // registerAppTool's config type has no scopeChallenge field (src/scope.ts).
  scopeAppTool(tool, writeScope());
}
