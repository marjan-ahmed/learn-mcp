import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { sealKey } from "../live-key";
import { askedBefore, DEMANDS, ready, type IdeaCount, type Written } from "../live-test";
import { filterInputs } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { LIVE_PAPER_URI } from "../ui/widgets";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, subjectInput } from "./inputs";

// The second half of a test (mock_paper is the first): takes the questions the
// assistant wrote, checks them, and shows them on a timed card. The student waits
// while they are written, so every field here is one the card or the check needs. Nothing is saved
// here. After a short test the card keeps how each SLO went as a practice state
// (save_practice), never in the student's progress: nobody has checked these questions.
//
// The key never comes back to the chat. Everything that gives an answer away (the
// letter, the working, why each wrong option is wrong, the mark points, the book
// line) is sealed (src/live-key.ts), and the card opens it with reveal_answers only
// once the student has finished. The structured answer reaches the model too, so it
// holds the questions, the options and the sealed text, nothing else.

const words = (max: number) => z.string().trim().min(1).max(max);

// working comes before correct on purpose: the assistant fills these in order, so
// it has solved the question before it names the letter.
export const writtenQuestion = z.strictObject({
  slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/).describe("The SLO from the plan."),
  type: z.enum(["mcq", "crq", "erq"]),
  demand: z.enum(DEMANDS).describe("The demand the plan gave this question: recall, understand or apply. Write to it, never easier."),
  idea: words(200).optional().describe("The idea the plan names for this question, copied exactly. Left out when it names none."),
  marks: z.number().int().min(1).max(8),
  quote: words(400).optional().describe("Five to twelve words in a row from one passage of this SLO, which the answer rests on, if you have its passages. Left out, Slate picks the nearest line of the book. Shown to the student after marking."),
  stem: words(900).describe("The question. Write formulae with real subscripts and arrows, such as H₂O and ⇌."),
  options: z.array(z.strictObject({ text: words(200).describe("Formulae as in the stem: [HI]², not [HI]^2."), why_wrong: words(300).optional().describe("For a wrong option: the slip that leads to it, in under twelve words.") })).max(4).optional().describe("MCQ: the four options, A to D."),
  working: words(600).optional().describe("MCQ: the question solved from the passage, in one or two short sentences, without naming a letter. Shown to the student after marking."),
  correct: z.enum(["A", "B", "C", "D"]).optional().describe("MCQ: the letter the working reached."),
  blind: z.enum(["A", "B", "C", "D"]).optional().describe("MCQ: the letter you reach when you solve it again from the stem and options alone, without your working. Slate leaves out a question whose two letters differ."),
  parts: z.array(z.strictObject({ text: words(400), marks: z.number().int().min(1).max(8) })).max(6).optional().describe("Written question: its parts. The card adds a, b and so on."),
  points: z.array(words(300)).max(8).optional().describe("Written question: the mark points, one mark each."),
});

const inputSchema = z.strictObject({
  subject: subjectInput,
  level: levelInput,
  grade: filterInputs.grade,
  kind: z.enum(["practice", "short", "specimen"]),
  minutes: z.number().int().min(1).max(180).describe("As given in the plan."),
  part: z.number().int().min(1).max(30).optional(),
  parts: z.number().int().min(1).max(30).optional(),
  questions: z.array(writtenQuestion.extend({ quote: words(400).describe("Five to twelve words in a row from one passage of this SLO, which the answer rests on. Shown to the student after marking.") })).min(1).max(15).describe("The newly written questions, in the plan's order."),
});

const LETTERS = ["A", "B", "C", "D"];
export const testOutput = z.object({
  test_id: z.string().describe("For the card: names this test, so its result is kept once."),
  sealed: z.string().describe("For the card only: the answers, sealed. Nobody can read them until the card opens them after the student has finished."),
  subject: z.string(),
  grade: z.number(),
  kind: z.enum(["practice", "short", "specimen"]),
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
      options: z.array(z.object({ label: z.string(), text: z.string() })),
      parts: z.array(z.object({ part: z.string(), marks: z.number(), text: z.string() })),
      demand: z.enum(DEMANDS),
      asked: z
        .object({ times: z.number(), years: z.array(z.number()), paper1: z.number(), paper2: z.number(), papers: z.number(), line: z.string().describe("The count as the student reads it.") })
        .nullable()
        .describe("How often past papers asked this idea: in how many of the papers counted, which years, and how often in Paper I and Paper II. A count of the past, not a forecast."),
    }),
  ),
});

type Covered = { code: string; text: string; grade: number; topic: number; title: string; passages: { text: string }[]; ideas: IdeaCount[]; papers: number };

export type OpenInput = {
  subject: string;
  level?: string | undefined;
  grade?: number | undefined;
  kind: "practice" | "short" | "specimen";
  minutes: number;
  part?: number | undefined;
  parts?: number | undefined;
  questions: Written[];
};

// Checks the questions the assistant wrote, seals their keys and opens them on a
// card. Shared by show_test (a test from mock_paper's plan) and practice_question
// (one question, written and sent in one call). `again` says which tool to call
// with the corrected questions, and `plan` is added to a refusal so the second try
// has what the first one lacked.
export async function openTest({ subject, level, grade, kind, minutes, part = 1, parts = 1, questions: sent }: OpenInput, again: string, plan?: () => Promise<string>): Promise<CallToolResult> {
  let covered: Covered[];
  const tenant = getTenant();
  try {
    // Row-level security leaves out the chapters the student's plan doesn't open.
    covered = await forTenant(tenant, async (c) => {
      const { rows } = await c.query<Covered>(
        `SELECT o.code, o.text, t.grade, t.number AS topic, t.title, k.body -> 'passages' AS passages,
                coalesce((SELECT json_agg(json_build_object('title', i.title,
                            'years', coalesce((SELECT json_agg(DISTINCT p.year) FROM exam_idea_papers p WHERE p.idea_id = i.idea_id), '[]'),
                            'paper1', (SELECT count(*) FROM exam_idea_papers p WHERE p.idea_id = i.idea_id AND p.paper = 1),
                            'paper2', (SELECT count(*) FROM exam_idea_papers p WHERE p.idea_id = i.idea_id AND p.paper = 2)))
                            FROM exam_idea_slos x JOIN exam_ideas i USING (idea_id) WHERE x.slo_id = o.slo_id), '[]') AS ideas,
                (SELECT count(DISTINCT p.year)::int FROM exam_idea_papers p JOIN exam_ideas i USING (idea_id) JOIN topics y USING (topic_id)
                  WHERE y.subject_id = t.subject_id AND y.grade = t.grade) AS papers
           FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id) JOIN slo_packets k ON k.slo_id = o.slo_id
          WHERE su.slug = $1 AND ($2::text IS NULL OR su.level_code = $2) AND ($3::int IS NULL OR t.grade = $3) AND o.code = ANY ($4::text[])
            AND k.coverage <> 'not_covered' AND jsonb_array_length(coalesce(k.body -> 'passages', '[]')) > 0`,
        [subject, level ?? null, grade ?? null, sent.map((q) => q.slo)],
      );
      return rows;
    });
  } catch (err) {
    return databaseUnavailable(again, err);
  }
  const texts = new Map<string, string[]>();
  for (const s of covered) texts.set(s.code, [...(texts.get(s.code) ?? []), ...s.passages.map((p) => p.text)]);
  const { questions, left } = ready(sent, texts);
  // One bad question is left out. A test that lost more than a third goes back.
  if (questions.length < Math.ceil(sent.length * 0.6)) {
    const one = sent.length === 1;
    const help = plan ? await plan().catch(() => "") : "";
    return toolError(
      `The student has not seen this ${one ? "question, because it has a mistake" : "test, because too many questions have mistakes"}. Correct ${one ? "it" : "them"} and call ${again} again with every question, key included:\n${left.map((w) => `- ${w}`).join("\n")}${help ? `\n\n${help}` : ""}`,
    );
  }

  const slo = new Map(covered.map((s) => [s.code, s]));
  const codes = [...new Set(questions.map((q) => q.slo))];
  const topics = [...new Map(codes.map((code) => [slo.get(code)!.topic, slo.get(code)!.title]))];
  const about = codes.length === 1 ? `SLO ${codes[0]}` : topics.map(([n, title]) => (topics.length === 1 ? `Topic ${n}: ${title}` : `Topic ${n}`)).join(", ");
  const testId = crypto.randomUUID();
  let sealed: string;
  try {
    sealed = await sealKey(
      env.CONFIRM_STATE_KEY,
      tenant,
      testId,
      questions.map((q) => ({
        correct: q.correct ?? null,
        working: q.working ?? null,
        why_wrong: (q.options ?? []).map((o, n) => (LETTERS[n] === q.correct ? null : (o.why_wrong ?? null))),
        points: q.points ?? [],
        quote: q.quote ?? "",
      })),
    );
  } catch (err) {
    return databaseUnavailable(again, err);
  }
  const test: z.infer<typeof testOutput> = {
    test_id: testId,
    sealed,
    subject,
    grade: slo.get(codes[0]!)!.grade,
    kind,
    title: `${kind === "practice" ? "Practice question" : kind === "short" ? "Short test" : "Specimen exam"}, ${about}`,
    minutes,
    marks: questions.reduce((n, q) => n + q.marks, 0),
    part,
    parts,
    questions: questions.map((q, i) => ({
      number: i + 1,
      type: q.type,
      demand: q.demand,
      marks: q.marks,
      slo: q.slo,
      slo_text: slo.get(q.slo)!.text,
      stem: q.stem,
      options: (q.options ?? []).map((o, n) => ({ label: LETTERS[n]!, text: o.text })),
      parts: (q.parts ?? []).map((p, n) => ({ part: String.fromCharCode(97 + n), marks: p.marks, text: p.text })),
      asked: askedBefore(q.idea, slo.get(q.slo)!.ideas, slo.get(q.slo)!.papers),
    })),
  };
  const text = [
    left.length ? `Slate left out ${left.length} of your questions, so don't mention the plan's number. ${left.join(" ")}` : "",
    `The student now sees the ${kind === "practice" ? "question" : `test: ${questions.length} questions, ${test.marks} marks, ${minutes} minutes`}. Say in one line that it's ready and that you wrote it, on AKU-EB's pattern. Slate checked that each question rests on the book, isn't answered by a line copied from it unless it is a recall question, and was solved to the same letter twice. It can't prove every key is right.`,
    "Slate has sealed the key: the card opens it only after the student answers. Don't give any answer, letter, working or hint in the chat before then, even if they ask, and don't repeat the key you wrote: when they finish, the card tells you what they chose and the right answer.",
    "After marking, the card says in how many of the past papers counted a question's idea came, and how often in Paper I and Paper II. That is a count of the past: never call it a prediction, or the question AKU-EB's.",
    "The card marks the MCQs. Written answers come to the chat: mark each against the points you wrote, one mark for each separate point, quoting the student's own words, and call the mark an estimate. Don't use check_answer, because these questions have no number in Slate. Nothing here counts in their progress: after a practice question or a short test the card keeps only whether each SLO is learning, passed or weak, as practice.",
    "If a student doubts an answer, work the question out again. If the key was wrong, say so plainly and give the mark.",
    "If this app shows no card, ask the questions in the chat, one at a time, and give each answer only after the student has answered it.",
  ]
    .filter(Boolean)
    .join(" ");
  return { content: [{ type: "text", text }], structuredContent: test };
}

export function registerShowTest(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "show_test",
    {
      title: "Show the test",
      description:
        "Opens a timed test on a card, from questions newly written to a plan from mock_paper with the specimen-formula skill, each sent with its key. " +
        "Checks that every question is whole, is on an SLO Slate covers, rests on words that are in the book, isn't answered by copying the book unless it is recall, and was solved to the same letter twice, and leaves out one that isn't. " +
        "Slate seals the keys: they never come back to the chat, and the card opens them only after the student answers. The card marks the MCQs. A short test's MCQ results are kept as practice (learning, passed or weak for each SLO), never as marks.",
      inputSchema,
      outputSchema: testOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: LIVE_PAPER_URI } },
    },
    async (input) => openTest(input, "show_test"),
  );
  scopeAppTool(tool, readScope());
}
