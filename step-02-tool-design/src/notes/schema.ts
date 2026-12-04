import { z } from "zod";

// One place for every note shape. Each schema gives the TypeScript type, the
// runtime check and the JSON Schema the model reads, so they can't drift apart.

// Note IDs look like "n_" plus 15 lowercase letters or digits (see newNoteId in
// store.ts). Checking the format in the schema stops a made-up ID before it
// reaches KV.
export const noteIdSchema = z
  .string()
  .regex(/^n_[0-9a-z]{15}$/, 'A note ID looks like "n_" followed by 15 letters or digits, for example "n_2c3tk0b1q9zz4f1".')
  .describe('The note\'s ID exactly as list_notes or create_note returned it, for example "n_2c3tk0b1q9zz4f1".');

// An enum, not free text: the model can only pick a kind Stockroom's reps use,
// and summaries stay consistent.
export const noteKindSchema = z
  .enum(["call", "meeting", "email", "visit", "other"])
  .describe("How the rep was in touch with the customer: call, meeting, email, visit, or other.");

export const noteSchema = z.object({
  id: noteIdSchema,
  account: z.string().describe("The customer account the note is about."),
  kind: noteKindSchema,
  text: z.string().describe("What happened and what was agreed, in the rep's words."),
  followUpOn: z.string().optional().describe("The follow-up date (YYYY-MM-DD), if one was set."),
  createdAt: z.string().describe("When the note was saved, as an ISO 8601 timestamp in UTC."),
});
export type Note = z.infer<typeof noteSchema>;

// What list_notes returns for each note: enough to pick one, not the full text.
// It is also what we store as KV metadata, which must stay under 1,024 bytes.
export const noteSummarySchema = z.object({
  id: noteIdSchema,
  account: z.string(),
  kind: noteKindSchema,
  preview: z.string().describe("The first 80 characters of the note's text."),
  followUpOn: z.string().optional(),
  createdAt: z.string(),
});
export type NoteSummary = z.infer<typeof noteSummarySchema>;
