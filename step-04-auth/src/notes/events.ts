// A tiny hook so the notes store can say "the notes changed" without knowing
// anything about MCP. src/index.ts connects it to the MCP handler, which turns
// it into a notifications/resources/list_changed message. Keeping it here (and
// not importing the handler into the store) avoids an import cycle:
// index -> server -> tools -> store -> index.
//
// This holds a function, not data, and it is set once when the Worker starts,
// so it does not break the rule of keeping no data in memory between requests.

let listener: (() => void) | undefined;

export function onNotesChanged(callback: () => void): void {
  listener = callback;
}

export function notesChanged(): void {
  listener?.();
}
