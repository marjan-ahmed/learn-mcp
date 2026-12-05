import { McpServer } from "@modelcontextprotocol/server";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListNotes } from "./tools/list-notes";

// The factory the handler calls on every request. It builds a brand-new
// McpServer each time, so nothing from one request can leak into another.
// The notes themselves live in Workers KV (see src/notes/store.ts), under keys
// that start with the signed-in user's company and user ID.
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });

  registerListNotes(server);
  registerGetNote(server);
  registerCreateNote(server);
  registerDeleteNote(server);
  // Admins only: the handler checks the caller's role on every call.
  registerListCompanyMembers(server);

  // The same notes, as resources the app or user can attach...
  registerNoteResources(server);
  // ...and as a prompt a person can pick to start a summary.
  registerSummarizeNotes(server);

  return server;
}
