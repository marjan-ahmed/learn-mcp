import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { QUESTION_COLUMNS, questionLines, type Question } from "../content";
import { forTenant } from "../db/tenant";
import { filterInputs } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { PRACTICE_URI } from "../ui/widgets";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, questionSchema, READ_HINTS, subjectInput } from "./inputs";

// The board's own questions are kept for specimen exams, where they are named as
// the board's once marked, so none is given here.
const outputSchema = z.object({
  question: questionSchema,
  seen_before: z.boolean().describe("True when every matching question has been tried, so this one is a repeat."),
});

export function registerPracticeQuestion(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "practice_question",
    {
      title: "Get a practice question",
      description:
        "Asks one question at a time: for a student who asks for an MCQ, a CRQ, a quiz, or practice on a topic or SLO. " +
        "Shows an MCQ, short CRQ or long ERQ the signed-in person hasn't answered yet, with a place to answer. " +
        "It comes without the answer, which stays hidden until the person's own answer is marked.",
      inputSchema: z.strictObject({
        subject: subjectInput,
        level: levelInput,
        grade: filterInputs.grade,
        topic: filterInputs.topic,
        slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/).optional().describe("Only this SLO number."),
        type: z.enum(["mcq", "crq", "erq"]).optional().describe("Only this kind of question."),
      }),
      outputSchema,
      annotations: { ...READ_HINTS, idempotentHint: true },
      _meta: { ui: { resourceUri: PRACTICE_URI } },
    },
    async ({ subject, level, grade, topic, slo, type }) => {
      const tenant = getTenant();
      try {
        const { rows, others } = await forTenant(tenant, async (c) => {
          const { rows } = await c.query<Question & { tried: number }>(
              `SELECT ${QUESTION_COLUMNS},
                      (SELECT count(*)::int FROM attempts a WHERE a.org_id = $6 AND a.user_id = $7 AND a.question_id = q.question_id) AS tried
                 FROM questions q
                 JOIN slos o USING (slo_id)
                 JOIN subtopics st USING (subtopic_id)
                 JOIN topics t USING (topic_id)
                 JOIN subjects su USING (subject_id)
                WHERE q.status <> 'rejected' AND q.origin = 'slate' AND su.slug = $1 AND ($2::text IS NULL OR su.level_code = $2) AND ($3::text IS NULL OR t.number::text = $3)
                  AND ($4::text IS NULL OR o.code = $4) AND ($5::text IS NULL OR q.type = $5) AND ($8::int IS NULL OR t.grade = $8)
                ORDER BY tried, q.question_id
                LIMIT 1`,
              [subject, level ?? null, topic ?? null, slo ?? null, type ?? null, tenant.orgId, tenant.userId, grade ?? null],
            );
          if (rows.length || !type) return { rows, others: "" };
          // Nothing of this kind: say which kinds there are.
          const kinds = await c.query<{ kind: string }>(
            `SELECT upper(q.type) || ' (' || count(*) || ')' AS kind
               FROM questions q
               JOIN slos o USING (slo_id)
               JOIN subtopics st USING (subtopic_id)
               JOIN topics t USING (topic_id)
               JOIN subjects su USING (subject_id)
              WHERE q.status <> 'rejected' AND q.origin = 'slate' AND su.slug = $1 AND ($2::text IS NULL OR su.level_code = $2) AND ($3::text IS NULL OR t.number::text = $3)
                AND ($4::text IS NULL OR o.code = $4) AND ($5::int IS NULL OR t.grade = $5)
              GROUP BY q.type ORDER BY q.type`,
            [subject, level ?? null, topic ?? null, slo ?? null, grade ?? null],
          );
          return { rows, others: kinds.rows.map((k) => k.kind).join(", ") };
        });
        const found = rows[0];
        if (!found) {
          return toolError(
            `Slate has no such practice question in ${subject} yet. ` +
              (others ? `For the same place it has: ${others}. Offer one of those and call practice_question again. ` : "Leave out type, slo or topic, or call list_slos to see which SLOs have questions. ") +
              "Don't write one yourself: it would have no approved mark scheme, and its mark couldn't be saved.",
          );
        }
        const { tried, ...question } = found;
        const text = `${tried ? "All matching questions have been tried; this is one again.\n" : ""}${questionLines(question)}\n\nAsk for the person's answer, then call check_answer with question_id ${question.question_id}.`;
        return { content: [{ type: "text", text }], structuredContent: { question, seen_before: tried > 0 } };
      } catch (err) {
        return databaseUnavailable("practice_question", err);
      }
    },
  );
  scopeAppTool(tool, readScope());
}
