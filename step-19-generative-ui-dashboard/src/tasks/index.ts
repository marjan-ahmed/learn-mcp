import { ProtocolError, ProtocolErrorCode, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { currentRole } from "../auth/caller";
import { forTenant } from "../db/tenant";
import { APPROVAL_EVENT, type Approval } from "../reports/params";
import type { SalesReport } from "../reports/steps";
import { getTenant, type TenantContext } from "../tenant";
import { diedSilently, summarize } from "../tools/get-report-status";
import { withSpan } from "../observability";

// MCP Tasks (the extension io.modelcontextprotocol/tasks, spec 2026-07-28) for
// the sales report Workflow of step 13.
//
// A task is not a new thing to store. The task ID IS the report ID, which is
// already the Workflow instance ID and the key of the reports row. So every
// copy of this stateless Worker can answer for a task, and a task's state is
// read from where the Workflow keeps it up to date (the reports row), never
// from memory.
//
// The wire shapes follow the extension's schema: tasks/get, tasks/update and
// tasks/cancel, a flat CreateTaskResult, and `input_required` with
// `inputRequests` answered through tasks/update. The SDK has no server helper
// for them yet, so they are written here, once.

export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";
const CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";

// Did THIS request declare the extension? A server may only return a task to a
// client that did; everyone else gets the ordinary tool answer.
export function clientSupportsTasks(ctx: ServerContext): boolean {
  const caps = (ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_KEY] as { extensions?: Record<string, unknown> } | undefined;
  return caps?.extensions?.[TASKS_EXTENSION_ID] !== undefined;
}

type ReportStatus = "queued" | "running" | "ready" | "awaiting_approval" | "published" | "refused" | "failed" | "cancelled";
type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

type Row = {
  report_id: string;
  year: number;
  status: ReportStatus;
  current_step: string | null;
  error: string | null;
  report: SalesReport | null;
  started_by: string;
  created_at: Date;
  finished_at: Date | null;
  published_at: Date | null;
};

const FINAL: ReportStatus[] = ["published", "ready", "refused", "failed", "cancelled"];

// The Workflow's states as the task's states (README: "mapped from the
// Workflow instance's status"). `ready` is a report that was built but never
// approved in time: the run is over, so the task is completed, and its result
// says it was not published.
function taskStatus(status: ReportStatus): TaskStatus {
  switch (status) {
    case "queued":
    case "running":
      return "working";
    case "awaiting_approval":
      return "input_required";
    case "published":
    case "ready":
      return "completed";
    case "cancelled":
      return "cancelled";
    case "refused":
    case "failed":
      return "failed";
  }
}

// The one question a report asks a person: publish it? Its key never changes
// and is never reused (the spec asks for keys unique over the task's life).
export const approvalKey = (taskId: string) => `approve-${taskId}`;

function view(row: Row) {
  const status = taskStatus(row.status);
  const taskId = row.report_id;
  const base = {
    taskId,
    status,
    statusMessage: message(row),
    createdAt: row.created_at.toISOString(),
    lastUpdatedAt: (row.published_at ?? row.finished_at ?? new Date()).toISOString(),
    // Reports are kept (the row outlives the Workflow's own history).
    ttlMs: null,
    pollIntervalMs: status === "working" ? 5_000 : 15_000,
  };
  const summary = row.report ? summarize(row.report) : null;
  switch (status) {
    case "input_required":
      return {
        ...base,
        inputRequests: {
          [approvalKey(taskId)]: {
            method: "elicitation/create",
            params: {
              mode: "form",
              message:
                `The ${row.year} sales report is built (${summary?.totals.orders ?? 0} orders, revenue ${summary?.totals.revenue ?? 0}). ` +
                "Publish it? A company admin answers this.",
              requestedSchema: {
                type: "object",
                properties: { approve: { type: "boolean", title: "Publish this report" } },
                required: ["approve"],
              },
            },
          },
        },
      };
    case "completed": {
      const published = row.status === "published";
      const text = summary
        ? `The ${row.year} report is ${published ? "published" : "built but was not published"}: ${summary.totals.orders} orders, revenue ${summary.totals.revenue}.${row.error ? ` ${row.error}` : ""}`
        : `The ${row.year} report finished.`;
      return { ...base, result: { content: [{ type: "text", text }], structuredContent: { run_id: taskId, year: row.year, published, summary } } };
    }
    case "failed":
      // -32603: the run broke on our side. The row's text is already safe to show.
      return { ...base, error: { code: -32603, message: row.error ?? "The report could not be finished." } };
    default:
      return base;
  }
}

function message(row: Row): string {
  switch (row.status) {
    case "queued":
      return "Waiting to start.";
    case "running":
      return row.current_step ? `Building the ${row.year} report: ${row.current_step}.` : `Building the ${row.year} report.`;
    case "awaiting_approval":
      return "Built. Waiting for a company admin to approve publishing.";
    case "published":
      return "Published.";
    case "ready":
      return row.error ?? "Built, not published.";
    case "cancelled":
    case "refused":
    case "failed":
      return row.error ?? "Stopped.";
  }
}

// One report of the caller's company. Another company's ID answers exactly like
// an ID that doesn't exist (row-level security hides the row), and the spec's
// code for either is -32602.
const NOT_FOUND = "Unknown or expired task.";

async function load(tenant: TenantContext, taskId: string): Promise<Row> {
  if (!z.uuid().safeParse(taskId).success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, NOT_FOUND);
  const found = await forTenant(tenant, (client) =>
    client.query<Row>(
      `SELECT report_id, year, status, current_step, error, report, started_by, created_at, finished_at, published_at
         FROM reports WHERE org_id = $1 AND report_id = $2`,
      [tenant.orgId, taskId],
    ),
  );
  const row = found.rows[0];
  if (!row) throw new ProtocolError(ProtocolErrorCode.InvalidParams, NOT_FOUND);
  return row;
}

// Stops a run: the row first (so a step that is still running can no longer
// revive it), then the Workflow instance. Both are safe to repeat.
async function cancelRun(tenant: TenantContext, row: Row, reason: string): Promise<Row> {
  const updated = await forTenant(tenant, (client) =>
    client.query<Row>(
      `UPDATE reports SET status = 'cancelled', error = $3, finished_at = COALESCE(finished_at, now())
        WHERE org_id = $1 AND report_id = $2 AND status IN ('queued', 'running', 'awaiting_approval')
        RETURNING report_id, year, status, current_step, error, report, started_by, created_at, finished_at, published_at`,
      [tenant.orgId, row.report_id, reason],
    ),
  );
  try {
    await (await env.SALES_REPORT.get(row.report_id)).terminate();
  } catch {
    // Already finished or gone: the row says what happened.
  }
  return updated.rows[0] ?? (await load(tenant, row.report_id));
}

// Authority at run time: a task that is waiting for a person must not wait on
// someone who has since left. Checked on every read and every answer, against
// the database, never against the role the run began with.
async function settle(tenant: TenantContext, row: Row): Promise<Row> {
  if (row.status !== "awaiting_approval") return row;
  if ((await currentRole(row.started_by, tenant.orgId)) !== null) return row;
  return cancelRun(tenant, row, "Cancelled: the person who started this report is no longer a member of the company.");
}

async function current(taskId: string): Promise<{ tenant: TenantContext; row: Row }> {
  const tenant = getTenant();
  let row = await settle(tenant, await load(tenant, taskId));
  if ((row.status === "queued" || row.status === "running") && (await diedSilently(row.report_id))) {
    row = { ...row, status: "failed", error: "The background job stopped without finishing. Start the report again." };
  }
  return { tenant, row };
}

const taskIdParams = z.object({ taskId: z.string().min(1).max(100) });
const approvalAnswer = z.object({ action: z.enum(["accept", "decline", "cancel"]), content: z.object({ approve: z.boolean() }).optional() });

export function attachTasks(mcp: McpServer): void {
  const server = mcp.server;
  server.registerCapabilities({ extensions: { [TASKS_EXTENSION_ID]: {} } });

  // The result is read from the reports row each time. The finished report
  // comes back inline, as `result`; there is no separate result call.
  server.setRequestHandler("tasks/get", { params: taskIdParams }, async ({ taskId }) => {
    const { row } = await current(taskId);
    return { resultType: "complete", ...view(row) };
  });

  // The answer to the one question a report asks. Any other task, key or state
  // is acknowledged and ignored (the spec: ignore responses to keys that are
  // not outstanding).
  // The SDK lifts `inputResponses` out of the params into ctx.mcpReq.inputResponses
  // (bare response objects, keyed as in inputRequests), so they are read from there.
  server.setRequestHandler("tasks/update", { params: taskIdParams }, async ({ taskId }, ctx) => {
    const { tenant, row } = await current(taskId);
    const answer = approvalAnswer.safeParse(ctx.mcpReq.inputResponses?.[approvalKey(taskId)]);
    if (row.status !== "awaiting_approval" || !answer.success) return { resultType: "complete" };

    // The README's rule: the answer must come from the same person who started
    // the task. Publishing is also an admin's call (step 13), and the publish
    // step checks the role again before it publishes.
    if (tenant.userId !== row.started_by) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the person who started this report can answer it.");
    }
    if (tenant.role !== "admin") {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only a company admin can approve publishing. Ask an admin to approve the report.");
    }
    if (answer.data.action === "accept" && answer.data.content?.approve === true) {
      const approval: Approval = { approverId: tenant.userId };
      await withSpan("workflow.send_event", { "workflow.name": "sales-report", "workflow.instance_id": taskId, "workflow.event": APPROVAL_EVENT }, async () => (await env.SALES_REPORT.get(taskId)).sendEvent({ type: APPROVAL_EVENT, payload: approval }));
    } else {
      await cancelRun(tenant, row, "Cancelled: the approver chose not to publish it.");
    }
    return { resultType: "complete" };
  });

  // Cooperative, as the spec says: a final task is acknowledged and left alone.
  server.setRequestHandler("tasks/cancel", { params: taskIdParams }, async ({ taskId }) => {
    const { tenant, row } = await current(taskId);
    if (!FINAL.includes(row.status)) await cancelRun(tenant, row, "Cancelled on request.");
    return { resultType: "complete" };
  });
}
