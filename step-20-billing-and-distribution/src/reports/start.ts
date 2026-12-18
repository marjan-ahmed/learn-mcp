import { env } from "cloudflare:workers";
import { forTenant } from "../db/tenant";
import { safeDbErrorFields, salesDbUnavailable, toolError, type ToolError } from "../tools/errors";
import type { TenantContext } from "../tenant";
import { tenantEnvelope } from "../tenant/envelope";
import type { SalesReportParams } from "./params";
import { withSpan } from "../observability";

// Starts a sales report run: saves the reports row, then creates the Workflow
// instance with the same ID. Shared by start_sales_report (step 13's tool, kept
// as the fallback) and generate_sales_report (step 14's task), so both start
// exactly the same run and neither can drift from the other.
//
// The row is saved first so a status check has something to show before the
// Workflow's first step runs.

export type StartOutcome = { ok: true; reportId: string; alreadyRunning: boolean } | { ok: false; error: ToolError };

export async function startReport(tenant: TenantContext, year: number): Promise<StartOutcome> {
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
    return { ok: false, error: salesDbUnavailable("start_sales_report", err) };
  }

  const alreadyRunning = reportId !== newId;
  if (!alreadyRunning) {
    // The envelope comes from the verified token, never from tool input.
    const params: SalesReportParams = { envelope: tenantEnvelope(tenant), reportId, year };
    try {
      await withSpan("workflow.create", { "workflow.name": "sales-report", "workflow.instance_id": reportId }, () => env.SALES_REPORT.create({ id: reportId, params }));
    } catch (err) {
      console.error(JSON.stringify({ event: "report_start_failed", reportId, ...safeDbErrorFields(err) }));
      await forTenant(tenant, (client) =>
        client.query("UPDATE reports SET status = 'failed', error = $3, finished_at = now() WHERE org_id = $1 AND report_id = $2", [
          tenant.orgId,
          reportId,
          "The background job could not be started.",
        ]),
      ).catch(() => {});
      return { ok: false, error: toolError("No report was started: the background job could not be created. Try again in a moment.") };
    }
  }
  return { ok: true, reportId, alreadyRunning };
}
