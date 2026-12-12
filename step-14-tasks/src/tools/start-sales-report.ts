import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import type { SalesReportParams } from "../reports/params";
import { getTenant } from "../tenant";
import { tenantEnvelope } from "../tenant/envelope";
import { safeDbErrorFields, salesDbUnavailable, toolError } from "./errors";
import { writeLimit } from "./write-limit";

// Starts a generate_sales_report run (src/reports/workflow.ts) and answers at
// once with its ID. It saves the report's row first, so get_report_status has
// something to show before the first step runs, then creates the instance with
// the same ID.

const inputSchema = z.strictObject({
  year: z.number().int().min(2000).max(2100).describe("The calendar year to report on, e.g. 2026."),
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
      title: "Start a yearly sales report",
      description:
        "Starts building a full sales report for one calendar year of the user's company (totals by month, best products and best customers) as a background job, and returns a run_id at once. " +
        "Use it when the user asks for a yearly or year-end report to be produced and saved; for a quick total or a chart, use get_sales_summary instead. " +
        "The report is not ready when this returns: tell the user it is running, then follow it with get_report_status. " +
        "If you already have a run for that year still being built, its run_id is returned instead of starting another.",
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
    async ({ year }) => {
      const limited = await writeLimit("start_sales_report");
      if (limited) return limited;
      const tenant = getTenant();
      const newId = crypto.randomUUID();

      let reportId: string;
      try {
        reportId = await forTenant(tenant, async (client) => {
          // Two calls at the same moment take turns here, so they can't both start a run.
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`report:${tenant.orgId}:${tenant.userId}:${year}`]);
          // Only a recent run counts as "still running", so one that died without
          // saying so can't block this year for ever.
          const running = await client.query<{ report_id: string }>(
            `SELECT report_id FROM reports
              WHERE org_id = $1 AND started_by = $2 AND year = $3 AND status IN ('queued', 'running')
                AND created_at > now() - interval '1 hour'
              ORDER BY created_at DESC LIMIT 1`,
            [tenant.orgId, tenant.userId, year],
          );
          if (running.rows[0]) return running.rows[0].report_id;
          await client.query("INSERT INTO reports (org_id, report_id, started_by, request_id, year) VALUES ($1, $2, $3, $4, $5)", [
            tenant.orgId,
            newId,
            tenant.userId,
            tenant.requestId,
            year,
          ]);
          return newId;
        });
      } catch (err) {
        return salesDbUnavailable("start_sales_report", err);
      }

      const alreadyRunning = reportId !== newId;
      if (!alreadyRunning) {
        // The envelope comes from the verified token, never from tool input.
        const params: SalesReportParams = { envelope: tenantEnvelope(tenant), reportId, year };
        try {
          await env.SALES_REPORT.create({ id: reportId, params });
        } catch (err) {
          console.error(JSON.stringify({ event: "report_start_failed", reportId, ...safeDbErrorFields(err) }));
          await forTenant(tenant, (client) =>
            client.query("UPDATE reports SET status = 'failed', error = $3, finished_at = now() WHERE org_id = $1 AND report_id = $2", [
              tenant.orgId,
              reportId,
              "The background job could not be started.",
            ]),
          ).catch(() => {});
          return toolError("No report was started: the background job could not be created. Try start_sales_report again in a moment.");
        }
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
}
