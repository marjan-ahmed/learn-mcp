import { redactedMessage } from "../redact";
// Tool errors the model can act on. Each one says what went wrong and what to
// do next, and comes back as an `isError` result instead of a thrown exception,
// so the model reads it like any other answer and can recover.

export type ToolError = { isError: true; content: { type: "text"; text: string }[] };

export function toolError(text: string): ToolError {
  return { isError: true, content: [{ type: "text", text }] };
}

// What may go into a log about a database error: never row data (book
// lesson 19.10). A Postgres error carries the failing row in `detail`
// ("Failing row contains (org_..., user_..., ...)"), the statement's context in
// `where`, and some messages quote a value ('invalid input syntax for type
// integer: "abc"'). So for an error from Postgres (one with a five-character
// SQLSTATE code) we log only the code, the table and the constraint: enough
// to find the bug, nothing of anyone's data. Errors that never reached
// Postgres (a dropped connection, a timeout) have no row in them, so their
// message is kept.
export function safeDbErrorFields(err: unknown): Record<string, string> {
  const e = (typeof err === "object" && err !== null ? err : {}) as { code?: unknown; table?: unknown; constraint?: unknown; message?: unknown };
  if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) {
    const fields: Record<string, string> = { sqlstate: e.code };
    if (typeof e.table === "string") fields.table = e.table;
    if (typeof e.constraint === "string") fields.constraint = e.constraint;
    return fields;
  }
  // A non-SQL error (network, TLS, a driver message) can quote a
  // connection string or a value, so its message is redacted before logging.
  return { message: redactedMessage(err) };
}

// Neon or D1 failed (a network fault, a slow cold start, an outage). The safe
// fields go to our logs; the model gets a plain next step and nothing about our
// internals or anyone's data.
export function databaseUnavailable(tool: string, err: unknown): ToolError {
  console.error(JSON.stringify({ event: "db_error", tool, ...safeDbErrorFields(err) }));
  return toolError(`Slate's records didn't respond just now. Nothing was changed. Try ${tool} again in a moment.`);
}
