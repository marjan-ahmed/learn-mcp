import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { QUESTION_COLUMNS, questionLines, type Question } from "../content";
import { forTenant } from "../db/tenant";
import { filterInputs } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { PRACTICE_URI } from "../ui/widgets";
import { UNTRUSTED_META_KEY } from "../untrusted";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, questionSchema, READ_HINTS, subjectInput } from "./inputs";
import { build, briefText } from "./mock-paper";
import { openTest, testOutput, writtenQuestion } from "./show-test";

// Practice questions are written fresh by the assistant, every time, with the
// specimen-formula skill, and sent with their key in one call: Slate checks the
// question (src/live-test.ts), seals the key (src/live-key.ts) and opens it on the
// card in the same call. The key never comes back to the chat before the student
// answers. Called without a question, it returns a plan to write from, which is
// also what a refused question gets back, so the second try has the passages.
//
// Slate's stored questions are the fallback: where there are no book passages to
// write from, or when the app can't show a written test (bank true). The board's own
// questions are kept for specimen exams, where they are named as the board's once
// marked, so none is given here.
const outputSchema = z.object({
  mode: z.enum(["written", "write", "stored"]).describe("written: the question you sent, open on the card with its key sealed. write: a plan to write one question from. stored: one of Slate's stored questions."),
  test: testOutput.optional().describe("For written: the question as the card shows it. The key is sealed and opens only after the student answers."),
  plan: z.unknown().optional().describe("For write: the plan, the same shape as mock_paper's."),
  ready: z
    .object({ subject: z.string(), level: z.string().optional(), grade: z.number().optional(), topic: z.string().optional(), slo: z.string().optional(), type: z.enum(["mcq", "crq", "erq"]) })
    .optional()
    .describe("For write: what the card asks for with bank true when the new question doesn't arrive, so the student is never left waiting."),
  question: questionSchema.optional().describe("For stored: the question."),
  seen_before: z.boolean().optional().describe("For stored: true when every matching question has been tried, so this one is a repeat."),
});

export function registerPracticeQuestion(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "practice_question",
    {
      title: "Get a practice question",
      description:
        "Asks one question at a time: for a student who asks for an MCQ, a CRQ, a quiz, or practice on a topic or SLO. " +
        "Write the question yourself, new, on the specimen-formula skill, and send it with its key as question, with slo, in this one call: Slate checks it, seals the key and opens it on a card. The key never comes back to the chat, and the card opens it only after the student answers. " +
        "The formula, AKU-EB's way: one SLO, one idea the board repeats, a new real-life setting (never a textbook example as it stands), a one- or two-line stem, any twist as one word in capitals (NOT, EXCEPT, MOST), and four options alike in length, each wrong one a slip a student really makes. " +
        "Difficulty: an MCQ alone is understand or apply, never recall. Understand: explain or pick the reason, and the right option is never a copied line of the book. Apply: a new case or new numbers, two steps of thought. " +
        "Solve it in working, give the letter as correct, then solve it again from the stem and options alone and give that letter as blind. A written question has its parts and one mark point a mark. " +
        "If you don't know the SLO's number, find it with find_slo first. Without question, this returns a plan to write from, with the book passages.",
      inputSchema: z.strictObject({
        subject: subjectInput,
        level: levelInput,
        grade: filterInputs.grade,
        topic: filterInputs.topic,
        slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/).optional().describe("Only this SLO number."),
        type: z.enum(["mcq", "crq", "erq"]).optional().describe("Only this kind of question. Left out, an MCQ."),
        bank: z.boolean().optional().describe("True only for one of Slate's stored questions instead of a new one: when the student asks for one, or the card asks for it."),
        question: writtenQuestion.optional().describe("The question you wrote, with its key. Send it with slo, which must be the question's SLO."),
      }),
      outputSchema,
      annotations: { ...READ_HINTS, idempotentHint: true },
      _meta: { ui: { resourceUri: PRACTICE_URI } },
    },
    async ({ subject, level, grade, topic, slo, type, bank, question }) => {
      const tenant = getTenant();
      if (slo && topic) return toolError("Send an slo or a topic, not both.");
      if (question && !bank) {
        if (!slo || question.slo !== slo) return toolError("Send slo with the question, the same SLO as the question's own.");
        const minutes = question.type === "mcq" ? 2 : Math.max(4, (question.points?.length ?? 2) * 2);
        const plan = async () => {
          const brief = await forTenant(tenant, (c) => build(c, { subject, level, grade, slo, practice: question.type }));
          return typeof brief === "string" ? "" : `Here is the plan for this SLO, with its passages:\n${briefText(brief)}`;
        };
        const opened = await openTest({ subject, level, grade, kind: "practice", minutes, questions: [question] }, "practice_question", plan);
        if (opened.isError) return opened;
        return { ...opened, structuredContent: { mode: "written" as const, test: opened.structuredContent } };
      }
      try {
        if (!bank) {
          const brief = await forTenant(tenant, (c) => build(c, { subject, level, grade, topic, slo, practice: type ?? "mcq" }));
          if (typeof brief !== "string") {
            return { content: [{ type: "text", text: briefText(brief) }], structuredContent: { mode: "write" as const, plan: brief, ready: { subject, level, grade, topic, slo, type: type ?? "mcq" } }, _meta: { [UNTRUSTED_META_KEY]: ["plan.passages[].text"] } };
          }
          // No passages to write from: a stored question, if there is one.
        }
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
              (others ? `For the same place it has: ${others}. Offer one of those and call practice_question again. ` : "Leave out type, slo or topic, or call find_slo to see which SLOs have questions. ") +
              "Don't write one yourself: it would have no approved mark scheme, and its mark couldn't be saved.",
          );
        }
        const { tried, ...question } = found;
        const text = `${tried ? "All matching questions have been tried; this is one again.\n" : ""}${questionLines(question)}\n\nAsk for the person's answer, then call check_answer with question_id ${question.question_id}.`;
        return { content: [{ type: "text", text }], structuredContent: { mode: "stored" as const, question, seen_before: tried > 0 } };
      } catch (err) {
        return databaseUnavailable("practice_question", err);
      }
    },
  );
  scopeAppTool(tool, readScope());
}
