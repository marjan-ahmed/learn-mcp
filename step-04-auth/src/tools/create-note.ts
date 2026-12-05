import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { noteKindSchema, noteSchema, tagSchema, type Note } from "../notes/schema";
import { storeUnavailable } from "../notes/errors";
import { newNoteId, saveNote } from "../notes/store";

const inputSchema = z.object({
  account: z
    .string()
    .trim()
    .min(1, "The account name is empty. Ask the user which customer the note is about.")
    .max(100, "The account name is over 100 characters. Use the customer's usual short name.")
    .describe('The customer account the note is about, as the rep names it, for example "Karachi Foods".'),
  kind: noteKindSchema,
  text: z
    .string()
    .trim()
    .min(1, "The note text is empty. Ask the user what to record.")
    .max(2000, "The note text is over 2,000 characters. Shorten it, or save it as two notes.")
    .describe(
      'What happened and what was agreed, in the rep\'s words, for example "Called Ali, wants a price list on Friday." Up to 2,000 characters.',
    ),
  followUpOn: z.iso
    .date('followUpOn must be a date written as YYYY-MM-DD, for example "2026-12-11". Work out the date from words like "next Friday" first, or leave followUpOn out.')
    .optional()
    .describe('The date to follow up, as YYYY-MM-DD, for example "2026-12-11". Leave it out if the rep gave no date.'),
  tags: z
    .array(tagSchema)
    .max(5, "A note can have at most 5 tags. Keep the ones the rep will search by.")
    .optional()
    .describe(
      'Up to 5 short lowercase labels for grouping notes across accounts, for example ["price-list", "q1-renewals"]. Add tags only when the rep names them, never invent them.',
    ),
});

const outputSchema = z.object({ note: noteSchema });

export function registerCreateNote(server: McpServer): void {
  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Saves a new note about a customer account: a call, meeting, email or visit, any follow-up date, and optional tags. Use it when the user wants to record, log, jot down or remember something about a customer. It always adds a new note and never changes an existing one. Returns the saved note with its ID.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        // Not idempotent: calling it twice with the same input saves two notes.
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ account, kind, text, followUpOn, tags }) => {
      const now = new Date();
      const note: Note = { id: newNoteId(now), account, kind, text, createdAt: now.toISOString() };
      if (followUpOn) note.followUpOn = followUpOn;
      // Drop repeats ("price-list" twice) after the schema has lowercased them.
      if (tags?.length) note.tags = [...new Set(tags)];
      try {
        await saveNote(note);
      } catch (err) {
        // Not safe to retry blindly: if the write did land, a second call saves
        // a duplicate. So the model is told to check first.
        return storeUnavailable(
          "create_note",
          err,
          `The note may not have been saved. Call list_notes to check for a ${kind} note for ${account} before calling create_note again, so it isn't saved twice.`,
        );
      }

      const followUp = note.followUpOn ? `, follow up on ${note.followUpOn}` : "";
      const tagged = note.tags ? `, tagged ${note.tags.join(", ")}` : "";
      return {
        content: [{ type: "text", text: `Saved ${note.kind} note ${note.id} for ${note.account}${followUp}${tagged}.` }],
        structuredContent: { note },
      };
    },
  );
}
