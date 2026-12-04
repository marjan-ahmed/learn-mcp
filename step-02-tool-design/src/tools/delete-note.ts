import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { noteIdSchema } from "../notes/schema";
import { noteNotFound, storeUnavailable } from "../notes/errors";
import { findNote, removeNote } from "../notes/store";

const inputSchema = z.object({ id: noteIdSchema });

const outputSchema = z.object({
  deletedId: noteIdSchema,
  account: z.string().describe("The account the deleted note was about."),
});

export function registerDeleteNote(server: McpServer): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently deletes one customer account note by its ID. There is no undo. Use it only when the user asks to delete or remove a specific note. If you don't have the note's ID, find it with list_notes first.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        // Destructive: the host can ask the user before this runs.
        destructiveHint: true,
        // Idempotent: deleting the same note twice leaves things as one delete did.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      let note;
      try {
        note = await findNote(id);
        if (!note) return noteNotFound(id, ", so nothing was deleted");
        await removeNote(id);
      } catch (err) {
        // Safe to suggest a retry: deleting twice has the same effect as once.
        return storeUnavailable("delete_note", err, "The note may or may not have been deleted. Calling delete_note again is safe.");
      }
      return {
        content: [{ type: "text", text: `Deleted note ${id} for ${note.account}.` }],
        structuredContent: { deletedId: id, account: note.account },
      };
    },
  );
}
