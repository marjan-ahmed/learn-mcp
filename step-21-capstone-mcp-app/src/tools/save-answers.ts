import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { KEEP, saveRecords } from "../answers";
import { forTenant } from "../db/tenant";
import { filterInputs } from "../progress";
import { scopeAppTool, writeScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable } from "./errors";
import { subjectInput } from "./inputs";

// The test card's own tool, hidden from the model: keeps what the student wrote in
// a test the assistant wrote, with each question and its right answer, so they can
// find their mistakes later (my_mistakes). Nobody checked these questions, so it
// is a record of the student's words and never a mark toward progress.

const item = z.strictObject({
  number: z.number().int().min(1).max(30),
  slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/),
  type: z.enum(["mcq", "crq", "erq"]),
  marks: z.number().int().min(1).max(8),
  stem: z.string().trim().min(1).max(1500),
  answer: z.string().max(4000).describe("The student's own words, or the option letter for a multiple choice question. Empty when left blank."),
  right_answer: z.string().max(1500).nullable().describe("A multiple choice question's right option. For a written question, the mark points."),
  explanation: z.string().max(1500).nullable().describe("Why a wrong option goes wrong, or the working."),
  marks_awarded: z.number().int().min(0).max(8).nullable().describe("The marks a multiple choice question earned. Null for a written answer, which is marked in the chat."),
});

export function registerSaveAnswers(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "save_answers",
    {
      title: "Save my answers from a test",
      description: `Keeps what the student wrote in a test, with each question and its right answer, for ${KEEP}, for the test card. They can look at it later with my_mistakes. The same test counts once.`,
      inputSchema: z.strictObject({
        test_id: z.uuid(),
        subject: subjectInput,
        grade: filterInputs.grade.unwrap(),
        answers: z.array(item).min(1).max(15),
      }),
      outputSchema: z.object({ saved: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ test_id, subject, grade, answers }) => {
      const tenant = getTenant();
      try {
        const saved = await forTenant(tenant, (c) =>
          saveRecords(
            c,
            tenant,
            answers
              .filter((a) => a.answer.trim() !== "" || a.marks_awarded !== null)
              .map((a) => ({
                source: "test" as const,
                test_id,
                number: a.number,
                subject,
                grade,
                slo: a.slo,
                question_type: a.type,
                stem: a.stem,
                my_answer: a.answer,
                right_answer: a.right_answer,
                feedback: a.explanation,
                marks_awarded: a.marks_awarded !== null ? Math.min(a.marks_awarded, a.marks) : null,
                marks_total: a.marks,
              })),
          ),
        );
        return { content: [{ type: "text", text: `Kept ${saved} answer${saved === 1 ? "" : "s"} for ${KEEP}. The student can look at them with my_mistakes.` }], structuredContent: { saved } };
      } catch (err) {
        return databaseUnavailable("save_answers", err);
      }
    },
  );
  scopeAppTool(tool, writeScope());
}
