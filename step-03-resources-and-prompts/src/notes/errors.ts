// Tool errors the model can act on. Each one says what went wrong and what to
// do next, and comes back as an `isError` result instead of a thrown exception,
// so the model reads it like any other answer and can recover.

export type ToolError = { isError: true; content: { type: "text"; text: string }[] };

export function toolError(text: string): ToolError {
  return { isError: true, content: [{ type: "text", text }] };
}

// A note that isn't there. KV is eventually consistent, so a note saved in the
// last minute from somewhere else may not be visible yet: say so, instead of
// letting the model conclude it never existed.
export function noteNotFound(id: string, consequence = ""): ToolError {
  return toolError(
    `No note has the ID ${id}${consequence}. Call list_notes to see the notes and their IDs. If the note was saved in the last minute, it may not be visible here yet; try again shortly.`,
  );
}

// KV itself failed (a network fault, a rate limit, an outage). The details go
// to the Worker's logs for us; the model gets a plain next step and nothing
// about our internals.
export function storeUnavailable(tool: string, err: unknown, nextStep: string): ToolError {
  console.error(JSON.stringify({ event: "notes_store_error", tool, message: err instanceof Error ? err.message : String(err) }));
  return toolError(`The notes store didn't respond just now. ${nextStep}`);
}
