import { writeScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { APPROVAL_EVENT, type Approval } from "../reports/params";
import { confirm, confirmationInputs } from "../confirm";
import { getTenant } from "../tenant";
import { safeDbErrorFields, salesDbUnavailable, toolError } from "./errors";
import { requireAdmin } from "./require-admin";
import { writeLimit } from "./write-limit";
import { withSpan } from "../observability";

// An admin's approval of a built report. This tool does not publish: it checks
// the caller and the run, then sends the event the Workflow is waiting for. The
// publish step checks the rights again before it changes anything.

const inputSchema = z.strictObject({
  run_id: z.uuid().describe("The run_id of a report that is awaiting approval."),
  // Step 16: the two-call confirmation for clients without elicitation (src/confirm.ts).
  ...confirmationInputs,
});

const outputSchema = z.object({
  run_id: z.string(),
  status: z.enum(["approval_sent", "already_published"]),
});

export function registerApproveReport(server: McpServer): void {
  server.registerTool(
    "approve_report",
    {
      scopeChallenge: writeScope(),
      title: "Approve a sales report (admins only)",
      description:
        "Approves a built sales report so it gets published. Use it only when the user, after seeing the report with get_report_status, asks to approve it; never approve on your own. " +
        "The report must be in status awaiting_approval. Publishing happens a moment later, so confirm with get_report_status. " +
        "Publishing can't be undone, so the admin must confirm by typing PUBLISH: the first call changes nothing and asks them (a form, or a confirmation_token to send back with confirm_text). " +
        "When the first call returns a confirmation_token, follow its text exactly: if the admin already typed PUBLISH for this report, make the second call straight away in the same reply. " +
        "Only company admins may use it; for anyone else it returns a 403 error, which you should pass on plainly rather than retry.",
      inputSchema,
      outputSchema,
      annotations: {
        // It leads to a write (the report is published).
        readOnlyHint: false,
        // Nothing is deleted or overwritten.
        destructiveHint: false,
        // Approving twice publishes once.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ run_id, confirmation_token, confirm_text }, ctx) => {
      const limited = await writeLimit("approve_report");
      if (limited) return limited;
      const tenant = getTenant();
      const refused = requireAdmin(tenant, "approve reports");
      if (refused) return refused;

      let status: string | undefined;
      try {
        status = await forTenant(tenant, async (client) => {
          const found = await client.query<{ status: string }>("SELECT status FROM reports WHERE org_id = $1 AND report_id = $2", [tenant.orgId, run_id]);
          return found.rows[0]?.status;
        });
      } catch (err) {
        return salesDbUnavailable("approve_report", err);
      }
      // Another company's run reads exactly like one that doesn't exist.
      if (!status) return toolError("No report with that run_id was found in your company. Check the run_id that start_sales_report returned.");
      if (status === "published") {
        return {
          content: [{ type: "text", text: "That report is already published." }],
          structuredContent: { run_id, status: "already_published" as const },
        };
      }
      if (status !== "awaiting_approval") {
        return toolError(`Nothing was approved: the report is ${status}, not awaiting approval. Check it with get_report_status.`);
      }

      // Step 16: publishing can't be undone, so the admin confirms first.
      const confirmed = await confirm(
        ctx,
        {
          tool: "approve_report",
          args: { run_id },
          word: "PUBLISH",
          action: `This approves sales report ${run_id}, which is then published a few seconds later. A published report can't be unpublished.`,
        },
        { confirmation_token, confirm_text },
      );
      if (!confirmed.ok) return confirmed.result;

      try {
        const approval: Approval = { approverId: tenant.userId };
        await withSpan("workflow.send_event", { "workflow.name": "sales-report", "workflow.instance_id": run_id, "workflow.event": APPROVAL_EVENT }, async () => (await env.SALES_REPORT.get(run_id)).sendEvent({ type: APPROVAL_EVENT, payload: approval }));
      } catch (err) {
        console.error(JSON.stringify({ event: "report_approval_failed", reportId: run_id, ...safeDbErrorFields(err) }));
        return toolError("The approval could not be delivered to the report's background job. Try approve_report again in a moment.");
      }
      return {
        content: [{ type: "text", text: "Approval sent. The report is published in a few seconds if you are still an admin; check with get_report_status." }],
        structuredContent: { run_id, status: "approval_sent" as const },
      };
    },
  );
}
