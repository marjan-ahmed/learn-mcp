// Tool errors the model can act on. Each one says what went wrong and what to
// do next, and comes back as an `isError` result instead of a thrown exception,
// so the model reads it like any other answer and can recover.

export type ToolError = { isError: true; content: { type: "text"; text: string }[] };

export function toolError(text: string): ToolError {
  return { isError: true, content: [{ type: "text", text }] };
}

// Neon itself failed (a network fault, a cold start that took too long, an
// outage). The details go to the Worker's logs for us; the model gets a plain
// next step and nothing about our internals (no SQL, no host names).
export function salesDbUnavailable(tool: string, err: unknown): ToolError {
  console.error(JSON.stringify({ event: "sales_db_error", tool, message: err instanceof Error ? err.message : String(err) }));
  return toolError(`The sales database didn't respond just now. Nothing was changed. Try ${tool} again in a moment.`);
}

// The caller's company has no sales rows yet (a new company that was never
// seeded). Recoverable: the user runs the seed script once, then asks again.
export function noSalesData(orgId: string, tool: string): ToolError {
  return toolError(
    `Your company has no sales data yet, so ${tool} has nothing to read. To load the demo sales data into your company, run this once in the step folder: npm run db:seed -- ${orgId}  Then ask again.`,
  );
}
