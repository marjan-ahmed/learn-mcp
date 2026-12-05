import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { noteSummarySchema, tagSchema } from "../notes/schema";
import { storeUnavailable, toolError } from "../notes/errors";
import { listNotes } from "../notes/store";

const inputSchema = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("How many notes to return, newest first. Defaults to 20, at most 50."),
  cursor: z
    .string()
    .min(1)
    .max(1024)
    .optional()
    .describe("Leave it out for the newest notes. To get the next page, pass the nextCursor from the previous list_notes result."),
  tag: tagSchema
    .optional()
    .describe('Only list notes with this tag, for example "price-list". Leave it out to list every note.'),
});

const outputSchema = z.object({
  notes: z.array(noteSummarySchema),
  nextCursor: z.string().optional().describe("Present only when there are more notes. Pass it as cursor to get them."),
});

export function registerListNotes(server: McpServer): void {
  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "Lists the saved customer account notes, newest first, one page at a time. Each note comes with its ID, account, kind, follow-up date and an 80-character preview, not the full text: use get_note with an ID for that. Pass tag to list only the notes with that tag. Use it when the user asks what notes they have, what happened with customers lately, or which follow-ups are coming up.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, cursor, tag }) => {
      let page;
      try {
        page = await listNotes(limit, cursor, tag);
      } catch (err) {
        // With a cursor, the likely cause is a cursor KV didn't issue.
        // Without one, KV itself failed.
        if (cursor) {
          return toolError(
            "That cursor isn't valid. Call list_notes without a cursor to start from the newest notes, and only pass a nextCursor that list_notes returned.",
          );
        }
        return storeUnavailable("list_notes", err, "Try list_notes again in a moment.");
      }

      const lines = page.notes.map(
        (n) =>
          `- ${n.id} · ${n.account} · ${n.kind}${n.followUpOn ? ` · follow up ${n.followUpOn}` : ""}${n.tags ? ` · tags ${n.tags.join(", ")}` : ""}: ${n.preview}`,
      );
      const which = tag ? ` tagged "${tag}"` : "";
      const header =
        page.notes.length === 0
          ? `No notes${which} found${page.nextCursor ? " on this page" : ""}.`
          : `${page.notes.length} note${page.notes.length === 1 ? "" : "s"}${which}, newest first:`;
      // With a tag, a short or even empty page can still have matches after it.
      const more = page.nextCursor
        ? `\nMore notes${tag ? " may match" : " exist"}: call list_notes again with the nextCursor${tag ? " and the same tag" : ""} to see them.`
        : "";

      return {
        content: [{ type: "text", text: [header, ...lines].join("\n") + more }],
        structuredContent: page,
      };
    },
  );
}
