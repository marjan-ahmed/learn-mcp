import * as workers from "cloudflare:workers";

// Step 17: traces and the shape of our log lines, in one place.
//
// Cloudflare traces fetch calls, KV, D1, Durable Objects and the handlers by
// itself once traces are on (cloudflare.config.ts, observability.traces). It
// can't see inside our code, so it can't tell "the database was slow" from
// "the tool was slow". withSpan adds named spans around the calls that matter:
// each tool call, each database transaction, each queue send and each
// Workflow call. Spans nest by themselves (the runtime follows the async
// context), so a trace reads: tool -> db.transaction -> the socket to Neon.
//
// What goes into a span or a log line is chosen like the audit row
// (src/audit.ts): IDs, names, counts and short codes, never argument values,
// emails, CSV text, tokens or error messages (a message can quote a value or a
// connection string). An error is recorded by its type only.

type Attrs = Record<string, string | number | boolean | undefined>;

// Read through the module namespace, not a named import: if a runtime (an
// older local workerd, say) had no tracing API, a named import would fail to
// load the whole Worker. Here the code just runs without a span instead.
const tracing = (workers as { tracing?: Tracing }).tracing;

// A short, safe name for what went wrong: the error's class, plus the
// Postgres SQLSTATE when there is one (23505 = duplicate key, 57014 = query
// cancelled, ...). Never the message.
export function errorType(err: unknown): string {
  const e = (typeof err === "object" && err !== null ? err : {}) as { name?: unknown; code?: unknown };
  const name = typeof e.name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(e.name) ? e.name : "Error";
  return typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code) ? `${name}:${e.code}` : name;
}

// Runs fn inside a span named `name`. The span ends when fn settles; if fn
// throws, the span is marked as an error with the error's type, and the error
// is passed on unchanged (a span never swallows or changes an error).
export async function withSpan<T>(name: string, attrs: Attrs, fn: () => Promise<T>): Promise<T> {
  if (!tracing) return fn();
  return tracing.enterSpan(name, async (span) => {
    span.setAttributes(attrs);
    try {
      return await fn();
    } catch (err) {
      const type = errorType(err);
      span.recordException({ name: type });
      span.setStatus({ code: "error", message: type });
      throw err;
    }
  });
}

// One tool call, as the structured log line Workers Logs stores and indexes.
// Built here as a pure function, so a test can check it holds no values.
export type ToolCallLog = {
  orgId: string;
  actor: string;
  actorType: "user" | "service";
  tool: string;
  outcome: string;
  code: string | null;
  errorType?: string;
  argKeys: string[];
  requestId: string;
  durationMs: number;
};

export function toolCallLogLine(row: ToolCallLog): Record<string, unknown> {
  return {
    // `audit: true` stays from step 16, so one Workers Logs filter still finds
    // every audit line (tool calls and the service jobs in src/auth/service.ts).
    audit: true,
    event: "tool_call",
    tool: row.tool,
    org_id: row.orgId,
    actor: row.actor,
    actor_type: row.actorType,
    outcome: row.outcome,
    code: row.code,
    error_type: row.errorType ?? null,
    arg_keys: row.argKeys,
    request_id: row.requestId,
    duration_ms: Math.max(0, Math.round(row.durationMs)),
  };
}
