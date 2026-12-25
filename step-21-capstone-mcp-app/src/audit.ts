import { forTenant } from "./db/tenant";
import { getTenant } from "./tenant";
import { toolCallLogLine } from "./observability";
import { safeDbErrorFields } from "./tools/errors";

// Step 16 (SECURITY.md R9): the audit log, one row per tool call, in Neon's
// audit_log table (db/neon/0020_audit_log.sql).
//
// Why Neon: it is the company's record, under the same row-level security as
// every business table, so a company sees only its own rows and an enterprise
// company's rows live in its own database. Log lines (Workers Logs) are kept
// too, but they are sampled, short-lived and not per company.
//
// What a row holds is chosen so the log itself can't leak: the user ID (not
// the email or name), the tool, the time, the outcome with a short code, the
// request ID, and the NAMES of the arguments, never their values. No CSV text,
// emails, confirmation words, tokens or webhook URLs are stored.

export type Outcome = "ok" | "input_required" | "refused" | "error";

// The fields of a row that come from the caller's verified tenant context.
// Kept here, so src/server.ts never names where a company's data lives
// (test/query-scope.test.ts: tools and the server stay tier-blind).
export function auditCaller(): Pick<AuditRow, "orgId" | "databaseBinding" | "actor" | "actorType" | "requestId"> {
  const tenant = getTenant();
  return { orgId: tenant.orgId, databaseBinding: tenant.databaseBinding, actor: tenant.userId, actorType: "user", requestId: tenant.requestId };
}

export type AuditRow = {
  orgId: string;
  databaseBinding?: string;
  actor: string;
  actorType: "user" | "service";
  tool: string;
  outcome: Outcome;
  code: string | null;
  // Step 17: only for the log line (the class of an exception), not stored.
  errorType?: string;
  argKeys: string[];
  requestId: string;
  durationMs: number;
};

// Sorts a tool's answer into an outcome and a short code. The texts matched
// are the server's own fixed error sentences (src/tools/*), never input.
export function classify(result: unknown): { outcome: Outcome; code: string | null } {
  const r = (result ?? {}) as { resultType?: string; isError?: boolean; content?: { type: string; text?: string }[] };
  if (r.resultType === "input_required") return { outcome: "input_required", code: "confirmation" };
  if (!r.isError) return { outcome: "ok", code: null };
  const text = r.content?.find((c) => c.type === "text")?.text ?? "";
  // A confirmation refusal says exactly why (src/confirm.ts), as a code.
  const refusal = (result as { _meta?: Record<string, unknown> } | null)?._meta?.["stockroom/refusal"];
  if (typeof refusal === "string") return { outcome: "refused", code: refusal };
  if (/^403 Forbidden/.test(text)) return { outcome: "refused", code: "forbidden" };
  if (/reached the limit of \d+/.test(text)) return { outcome: "refused", code: "rate_limited" };
  if (/^Nothing has changed yet\..*confirm/s.test(text)) return { outcome: "input_required", code: "confirmation" };
  if (/confirm|declined|cancelled/i.test(text) && /^Nothing was changed/.test(text)) return { outcome: "refused", code: "confirmation" };
  if (/didn't respond|couldn't be read just now|couldn't start just now/.test(text)) return { outcome: "error", code: "unavailable" };
  return { outcome: "refused", code: "tool_error" };
}

// Argument names only, capped. A key is a schema field name (we refuse
// unknown ones), so it holds no data.
export function argKeysOf(args: unknown): string[] {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return [];
  return Object.keys(args).slice(0, 50).map((k) => k.slice(0, 64));
}

// Writes one row in its own short transaction, for the row's company. A
// failure to audit is logged, and the call's answer still goes back: the
// alternative (refusing every call while Neon is slow) would turn an audit
// outage into a full outage. The log line has the same fields as the row, so
// nothing is lost from the Worker's logs either.
export async function writeAudit(row: AuditRow): Promise<void> {
  // Step 17: the same fields as the row, plus event and error_type, as one
  // JSON line (src/observability.ts builds it).
  console.log(JSON.stringify(toolCallLogLine(row)));
  try {
    await forTenant({ orgId: row.orgId, databaseBinding: row.databaseBinding }, (client) =>
      client.query(
        `INSERT INTO audit_log (org_id, actor, actor_type, tool, outcome, code, arg_keys, request_id, duration_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [row.orgId, row.actor, row.actorType, row.tool, row.outcome, row.code, row.argKeys, row.requestId, Math.max(0, Math.round(row.durationMs))],
      ),
    );
  } catch (err) {
    console.error(JSON.stringify({ event: "audit_write_failed", tool: row.tool, request_id: row.requestId, ...safeDbErrorFields(err) }));
  }
}
