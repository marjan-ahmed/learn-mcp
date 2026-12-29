import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { ready } from "../live-test";
import { filterInputs } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { LIVE_PAPER_URI } from "../ui/widgets";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, subjectInput } from "./inputs";

// The second half of a test (mock_paper is the first): takes the questions the
// assistant wrote, checks them, and shows them on a timed card. The student waits
// while they are written, so every field here is one the card or the check needs. Nothing is saved,
// here or in the student's progress: nobody has checked these questions, so their
// marks shouldn't decide what Slate calls a weak SLO.
//
// The card needs the key to mark the MCQs, so it is in the structured answer. The
// assistant wrote it, so that tells it nothing new.

const words = (max: number) => z.string().trim().min(1).max(max);

// working comes before correct on purpose: the assistant fills these in order, so
// it has solved the question before it names the letter.
const question = z.strictObject({
  slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/).describe("The SLO from the plan."),
  type: z.enum(["mcq", "crq", "erq"]),
  marks: z.number().int().min(1).max(8),
  quote: words(400).describe("Five to twelve words in a row from one passage of this SLO, which the answer rests on. Shown to the student after marking."),
  stem: words(900).describe("The question. Write formulae with real subscripts and arrows, such as H₂O and ⇌."),
  options: z.array(z.strictObject({ text: words(200).describe("Formulae as in the stem: [HI]², not [HI]^2."), why_wrong: words(300).optional().describe("For a wrong option: the slip that leads to it, in under twelve words.") })).max(4).optional().describe("MCQ: the four options, A to D."),
  working: words(600).optional().describe("MCQ: the question solved from the passage, in one or two short sentences, without naming a letter. Shown to the student after marking."),
  correct: z.enum(["A", "B", "C", "D"]).optional().describe("MCQ: the letter the working reached."),
  parts: z.array(z.strictObject({ text: words(400), marks: z.number().int().min(1).max(8) })).max(6).optional().describe("Written question: its parts. The card adds a, b and so on."),
  points: z.array(words(300)).max(8).optional().describe("Written question: the mark points, one mark each."),
});

const inputSchema = z.strictObject({
  subject: subjectInput,
  level: levelInput,
  grade: filterInputs.grade,
  kind: z.enum(["short", "specimen"]),
  minutes: z.number().int().min(1).max(180).describe("As given in the plan."),
  part: z.number().int().min(1).max(30).optional(),
  parts: z.number().int().min(1).max(30).optional(),
  questions: z.array(question).min(1).max(15).describe("The newly written questions, in the plan's order."),
});

const LETTERS = ["A", "B", "C", "D"];
const outputSchema = z.object({
  kind: z.enum(["short", "specimen"]),
  title: z.string(),
  minutes: z.number(),
  marks: z.number(),
  part: z.number(),
  parts: z.number(),
  questions: z.array(
    z.object({
      number: z.number(),
      type: z.enum(["mcq", "crq", "erq"]),
      marks: z.number(),
      slo: z.string(),
      slo_text: z.string(),
      stem: z.string(),
      options: z.array(z.object({ label: z.string(), text: z.string(), why_wrong: z.string().nullable() })),
      parts: z.array(z.object({ part: z.string(), marks: z.number(), text: z.string() })),
      correct: z.string().nullable(),
      working: z.string().nullable(),
      points: z.array(z.string()),
      quote: z.string(),
    }),
  ),
});

type Covered = { code: string; text: string; topic: number; title: string; passages: { text: string }[] };

export function registerShowTest(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "show_test",
    {
      title: "Show the test",
      description:
        "Opens a timed test on a card, from questions newly written to a test plan. " +
        "Checks that every question is whole, is on an SLO Slate covers and rests on words that are in the book, and leaves out one that isn't. The student answers on the card, which marks the MCQs. It saves nothing.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: LIVE_PAPER_URI } },
    },
    async ({ subject, level, grade, kind, minutes, part = 1, parts = 1, questions: sent }) => {
      let covered: Covered[];
      try {
        // Row-level security leaves out the chapters the student's plan doesn't open.
        covered = await forTenant(getTenant(), async (c) => {
          const { rows } = await c.query<Covered>(
            `SELECT o.code, o.text, t.number AS topic, t.title, k.body -> 'passages' AS passages
               FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id) JOIN slo_packets k ON k.slo_id = o.slo_id
              WHERE su.slug = $1 AND ($2::text IS NULL OR su.level_code = $2) AND ($3::int IS NULL OR t.grade = $3) AND o.code = ANY ($4::text[])
                AND k.coverage <> 'not_covered' AND jsonb_array_length(coalesce(k.body -> 'passages', '[]')) > 0`,
            [subject, level ?? null, grade ?? null, sent.map((q) => q.slo)],
          );
          return rows;
        });
      } catch (err) {
        return databaseUnavailable("show_test", err);
      }
      const texts = new Map<string, string[]>();
      for (const s of covered) texts.set(s.code, [...(texts.get(s.code) ?? []), ...s.passages.map((p) => p.text)]);
      const { questions, left } = ready(sent, texts);
      // One bad question is left out. A test that lost more than a third goes back.
      if (questions.length < Math.ceil(sent.length * 0.6)) return toolError(`The student has not seen this test, because too many questions have mistakes. Correct them and call show_test again with every question:\n${left.map((w) => `- ${w}`).join("\n")}`);

      const slo = new Map(covered.map((s) => [s.code, s]));
      const codes = [...new Set(questions.map((q) => q.slo))];
      const topics = [...new Map(codes.map((code) => [slo.get(code)!.topic, slo.get(code)!.title]))];
      const about = codes.length === 1 ? `SLO ${codes[0]}` : topics.map(([n, title]) => (topics.length === 1 ? `Topic ${n}: ${title}` : `Topic ${n}`)).join(", ");
      const test: z.infer<typeof outputSchema> = {
        kind,
        title: `${kind === "short" ? "Short test" : "Specimen exam"}, ${about}`,
        minutes,
        marks: questions.reduce((n, q) => n + q.marks, 0),
        part,
        parts,
        questions: questions.map((q, i) => ({
          number: i + 1,
          type: q.type,
          marks: q.marks,
          slo: q.slo,
          slo_text: slo.get(q.slo)!.text,
          stem: q.stem,
          options: (q.options ?? []).map((o, n) => ({ label: LETTERS[n]!, text: o.text, why_wrong: LETTERS[n] === q.correct ? null : (o.why_wrong ?? null) })),
          parts: (q.parts ?? []).map((p, n) => ({ part: String.fromCharCode(97 + n), marks: p.marks, text: p.text })),
          correct: q.correct ?? null,
          working: q.working ?? null,
          points: q.points ?? [],
          quote: q.quote,
        })),
      };
      const text = [
        left.length ? `Slate left out ${left.length} of your questions, so don't mention the plan's number. ${left.join(" ")}` : "",
        `The student now sees the test: ${questions.length} questions, ${test.marks} marks, ${minutes} minutes. Say in one line that it's ready and that you wrote it, on AKU-EB's pattern. Slate checked that each question rests on the book, not that every answer is right.`,
        "Don't show or hint at any answer until they have tried it.",
        "The card marks the MCQs. Written answers come to the chat: mark each against the points you wrote, one mark for each separate point, quoting the student's own words, and call the mark an estimate. Don't use check_answer, because these questions have no number in Slate. Nothing here is saved to their progress.",
        "If a student doubts an answer, work the question out again. If the key was wrong, say so plainly and give the mark.",
        "If this app shows no card, ask the questions in the chat, one at a time.",
      ]
        .filter(Boolean)
        .join(" ");
      return { content: [{ type: "text", text }], structuredContent: test };
    },
  );
  scopeAppTool(tool, readScope());
}
