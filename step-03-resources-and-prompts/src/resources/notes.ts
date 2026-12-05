import { ResourceNotFoundError, ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import { noteIdSchema } from "../notes/schema";
import { findNote, listNotes } from "../notes/store";

// Each note is also a resource at note://{id}. A resource is read, not called:
// the host app (or the user, through an attach menu) decides which notes to put
// in front of the model. The model still uses the tools to search and change
// notes; resources are for "I want this note in the conversation".

// resources/list returns at most this many notes, newest first. The SDK's list
// callback gets no cursor, so it cannot page; list_notes stays the way to see
// older notes.
const LISTED_NOTES = 100;

// How many note IDs to suggest while someone types a note:// URI.
const COMPLETIONS = 20;

export function registerNoteResources(server: McpServer): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const { notes } = await listNotes(LISTED_NOTES);
        return {
          resources: notes.map((n) => ({
            uri: `note://${n.id}`,
            name: n.id,
            // What a person sees in the attach menu.
            title: `${n.account} · ${n.kind} · ${n.createdAt.slice(0, 10)}`,
            description: n.preview,
            mimeType: "text/plain",
          })),
        };
      },
      complete: {
        id: async (value) => {
          const { notes } = await listNotes(LISTED_NOTES);
          return notes
            .map((n) => n.id)
            .filter((id) => id.startsWith(value))
            .slice(0, COMPLETIONS);
        },
      },
    }),
    {
      title: "Account note",
      description: "One Stockroom customer account note. Its content is the note's text, as the rep wrote it.",
      mimeType: "text/plain",
      // Notes change whenever a rep saves or deletes one, so nobody should cache
      // the list or a note. "private" also matters from step 4 on, when each
      // user sees only their own notes.
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    async (uri, variables) => {
      // A malformed ID can't be a note, so it gets the same "not found" as a
      // deleted one, without a trip to KV.
      const parsed = noteIdSchema.safeParse(variables.id);
      const note = parsed.success ? await findNote(parsed.data) : null;
      if (!note) {
        throw new ResourceNotFoundError(
          uri.href,
          `No note at ${uri.href}. List the notes again (resources/list or the list_notes tool): it may have been deleted.`,
        );
      }
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: note.text }] };
    },
  );
}
