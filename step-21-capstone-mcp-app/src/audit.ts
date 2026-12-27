import { forTenant } from "./db/tenant";
import { getTenant } from "./tenant";
import { toolCallLogLine } from "./observability";
import { safeDbErrorFields } from "./tools/errors";

// The audit log: one row per tool call, in Neon's audit_log table.
//
// What a row holds is chosen so the log itself can't leak: the user ID (never a
// name or email), the tool, the outcome with a short code, the request ID, and
// the NAMES of the arguments, never their values.

export type Outcome = "ok" | "input_required" | "refused" | "error";

export type AuditRow = {
  orgId: string;
  userId: string;
  tool: string;
  outcome: Outcome;
  code: string | null;
  // Only for the log line (the class of an exception), not stored.
  errorType?: string;
  argKeys: string[];
  requestId: string;
  durationMs: number;
};

export function auditCaller(): Pick<AuditRow, "orgId" | "userId" | "requestId"> {
  const { orgId, userId, requestId } = getTenant();
  return { orgId, userId, requestId };
}

// Sorts a tool's answer into an outcome and a short code. The texts matched
// are the server's own fixed error sentences (src/tools/*), never input.
export function classify(result: unknown): { outcome: Outcome; code: string | null } {
  const r = (result ?? {}) as { resultType?: string; isError?: boolean; content?: { type: string; text?: string }[] };
  if (r.resultType === "input_required") return { outcome: "input_required", code: "confirmation" };
  if (!r.isError) return { outcome: "ok", code: null };
  const text = r.content?.find((c) => c.type === "text")?.text ?? "";
  // A confirmation refusal says exactly why (src/confirm.ts), as a code.
  const refusal = (result as { _meta?: Record<string, unknown> } | null)?._meta?.["slate/refusal"];
  if (typeof refusal === "string") return { outcome: "refused", code: refusal };
  if (/^403 Forbidden/.test(text)) return { outcome: "refused", code: "forbidden" };
  if (/reached the limit of \d+/.test(text)) return { outcome: "refused", code: "rate_limited" };
  if (/^Nothing has changed yet\..*confirm/s.test(text)) return { outcome: "input_required", code: "confirmation" };
  if (/confirm|declined|cancelled/i.test(text) && /^Nothing was changed/.test(text)) return { outcome: "refused", code: "confirmation" };
  if (/didn't respond|couldn't start just now/.test(text)) return { outcome: "error", code: "unavailable" };
  return { outcome: "refused", code: "tool_error" };
}

// Argument names only, capped. A key is a schema field name (we refuse
// unknown ones), so it holds no data.
export function argKeysOf(args: unknown): string[] {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return [];
  return Object.keys(args).slice(0, 50).map((k) => k.slice(0, 64));
}

// Writes one row in its own short transaction. A failure to audit is logged and
// the answer still goes back: refusing every call while Neon is slow would turn
// an audit outage into a full one. The log line has the same fields.
export async function writeAudit(row: AuditRow): Promise<void> {
  console.log(JSON.stringify(toolCallLogLine(row)));
  try {
    await forTenant(row, (client) =>
      client.query(
        `INSERT INTO audit_log (org_id, user_id, tool, outcome, code, arg_keys, request_id, duration_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [row.orgId, row.userId, row.tool, row.outcome, row.code, row.argKeys, row.requestId, Math.max(0, Math.round(row.durationMs))],
      ),
    );
  } catch (err) {
    console.error(JSON.stringify({ event: "audit_write_failed", tool: row.tool, request_id: row.requestId, ...safeDbErrorFields(err) }));
  }
}
