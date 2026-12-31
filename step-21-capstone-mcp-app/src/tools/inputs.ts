import { z } from "zod";
import { filterInputs, LEVELS } from "../progress";

// How the content tools name a subject and a level.
export const subjectInput = filterInputs.subject.unwrap().describe("The subject's short name in lower case, such as chemistry.");
export const levelInput = z.enum(LEVELS).optional().describe("ssc (SSC Parts I and II) or hssc (HSSC Parts I and II). Leave out unless both have the subject.");
export const READ_HINTS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export const questionSchema = z.object({
  question_id: z.number(),
  type: z.enum(["mcq", "crq", "erq"]),
  marks: z.number(),
  approved: z.boolean().describe("True when Slate cleared the question for specimen exams. It is not a teacher's check: no teacher has checked Slate's questions yet, so never tell a student one has."),
  stem: z.string(),
  slo: z.string(),
  command_word: z.string(),
  options: z.array(z.object({ label: z.string(), text: z.string() })),
  parts: z.array(z.object({ part: z.string(), marks: z.number(), command_word: z.string(), text: z.string() })),
});
