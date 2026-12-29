import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { QUESTION_COLUMNS, questionLines, type Question } from "../content";
import { forTenant, type Self } from "../db/tenant";
import { askedTopics, filterInputs } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { Picker, pickShort, SHORT_TOPIC, type Candidate, type Near } from "../specimen";
import { MOCK_PAPER_URI } from "../ui/widgets";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, questionSchema, READ_HINTS, subjectInput } from "./inputs";

// A specimen exam: the board's paper pattern filled with approved questions, some
// the board's own from several years and the rest ours, built on its habits
// (src/specimen.ts chooses them). The database hides the board's questions until
// someone records permission to show them; the paper is then all ours, and says so.
// Whose question each one is, is told only after marking (mark_paper).
// A section with no questions is left out and named, so a topic test is never
// passed off as a full paper. Nothing is saved: each answer is marked by
// check_answer.
//
// A short test (an slo, or short with a topic) is the same thing in miniature, for
// a student who has just finished that part: a few MCQs and one or two written
// questions, with its own shorter clock.

const outputSchema = z.object({
  short: z.boolean().describe("True for a short test on one SLO or topic."),
  slo: z
    .object({ code: z.string(), text: z.string(), own: z.number().describe("How many of the questions are on this SLO. The others are on SLOs next to it.") })
    .nullable()
    .describe("The SLO a short test is about."),
  complete: z.boolean().describe("True only when every section of the board paper is filled."),
  built_at: z.iso.datetime().describe("When this paper was made."),
  edition: z.string().describe("The board's paper pattern this follows, such as 2027."),
  minutes: z.number(),
  marks: z.number(),
  sections: z.array(
    z.object({
      paper: z.number(),
      type: z.enum(["mcq", "crq", "erq"]),
      either_or: z.boolean().describe("True when the person answers one of these."),
      questions: z.array(questionSchema),
    }),
  ),
  missing: z.array(z.string()).describe("Parts of the board paper with no approved questions yet."),
  topics: z.array(z.object({ number: z.number(), title: z.string() })).describe("The topics this paper covers."),
  mix: z.object({ board: z.number(), slate: z.number() }).describe("How many questions are the board's own, and how many are Slate's."),
  often_asked: z
    .array(z.object({ topic: z.number(), title: z.string(), years: z.array(z.number()).describe("The past papers that asked it.") }))
    .describe("What the past papers asked most often in these topics, most first. A count of the past, not a forecast."),
  papers_counted: z.array(z.number()).describe("The years of the past papers counted."),
});

type Section = { section_id: number; subject_id: number; grade: number; edition: string; paper: number; minutes: number; paper_marks: number; type: "mcq" | "crq" | "erq"; question_count: number; marks_each: number; choice: number; topics: number[] };

type Often = z.infer<typeof outputSchema>["often_asked"][number];
const MOST_OFTEN = 10;
// A short test's own pace. The board gives longer, for a sitting with checking time.
const MINUTES_A_MARK = { mcq: 1, crq: 2 };

async function build(c: Client, who: Self, subject: string, level: string | null, grade: number | null, topics: string[] | null) {
  const { rows } = await c.query<Section>(
    `SELECT s.section_id, b.subject_id, b.grade, b.edition, b.paper, b.minutes, b.marks AS paper_marks, s.type, s.question_count, s.marks_each, x.choice,
            array_agg(t.number ORDER BY t.number) AS topics
       FROM paper_blueprints b
       JOIN subjects su USING (subject_id)
       JOIN blueprint_sections s USING (blueprint_id)
       JOIN blueprint_section_topics x USING (section_id)
       JOIN topics t USING (topic_id)
      WHERE su.slug = $1 AND ($2::text IS NULL OR su.level_code = $2) AND ($3::int IS NULL OR b.grade = $3)
      GROUP BY s.section_id, b.subject_id, b.grade, b.edition, b.paper, b.minutes, b.marks, s.position, s.type, s.question_count, s.marks_each, x.choice
      ORDER BY b.subject_id, b.grade, b.paper, s.position, x.choice`,
    [subject, level, grade],
  );
  // One paper at a time, when the subject has patterns for more than one part.
  const head = rows[0];
  const wanted = rows.filter((r) => r.subject_id === head!.subject_id && r.grade === head!.grade).filter((r) => !topics || r.topics.some((t) => topics.includes(String(t))));
  const sections: z.infer<typeof outputSchema>["sections"] = [];
  const missing: string[] = [];
  let marks = 0;
  let minutes = 0;
  const picker = new Picker();
  const mix = { board: 0, slate: 0 };
  for (const id of new Set(wanted.map((r) => r.section_id))) {
    const choices = wanted.filter((r) => r.section_id === id);
    const first = choices[0]!;
    const questions: Question[] = [];
    let filled = true;
    for (const choice of choices) {
      const pool = (
        await c.query<Question & Candidate>(
          `SELECT ${QUESTION_COLUMNS}, q.origin, q.paper_year, q.idea_id,
                  (SELECT count(*)::int FROM attempts a WHERE a.org_id = $5 AND a.user_id = $6 AND a.question_id = q.question_id) AS tried
             FROM questions q
             JOIN slos o USING (slo_id)
             JOIN subtopics st USING (subtopic_id)
             JOIN topics t USING (topic_id)
            WHERE q.status = 'approved' AND t.subject_id = $1 AND t.grade = $7 AND t.number = ANY ($2::int[]) AND q.type = $3 AND q.marks = $4`,
          [choice.subject_id, topics ? choice.topics.filter((t) => topics.includes(String(t))) : choice.topics, choice.type, choice.marks_each, who.orgId, who.userId, choice.grade],
        )
      ).rows;
      const byId = new Map(pool.map((q) => [q.question_id, q]));
      const found = picker.pick(choice.type, pool, choice.question_count).map((id): Question => {
        // Whose it is stays here until the paper is marked.
        const { origin, paper_year: _, idea_id: __, tried: ___, ...question } = byId.get(id)!;
        mix[origin]++;
        return question;
      });
      if (found.length < choice.question_count) {
        filled = false;
        missing.push(`paper ${choice.paper}: ${choice.question_count - found.length} ${choice.type.toUpperCase()} of ${choice.marks_each} mark(s), topic ${choice.topics.join("/")}`);
      }
      questions.push(...found);
    }
    if (questions.length === 0) continue;
    // Either/or counts once: the person answers one of the choices.
    const worth = filled || choices.length === 1 ? (choices.length > 1 ? first.question_count * first.marks_each : questions.length * first.marks_each) : first.marks_each;
    marks += worth;
    minutes += (worth * first.minutes) / first.paper_marks;
    sections.push({ paper: first.paper, type: first.type, either_or: choices.length > 1 && filled, questions });
  }
  const complete = !topics && missing.length === 0 && sections.length > 0;

  const covered = [...new Set(wanted.flatMap((r) => r.topics))].filter((t) => !topics || topics.includes(String(t))).sort((a, b) => a - b);
  return {
    short: false, slo: null, complete, edition: head?.edition ?? "", minutes: Math.round(minutes), marks, sections, missing, mix,
    ...(await background(c, head?.subject_id ?? 0, head?.grade ?? 0, covered, null)),
    patterned: rows.length > 0,
  };
}

// What goes with any test: its topics, what the board asked most, and the time.
async function background(c: Client, subjectId: number, grade: number, topics: number[], sloId: number | null) {
  const { rows: titles } = await c.query<{ number: number; title: string }>(
    "SELECT number, title FROM topics WHERE subject_id = $1 AND grade = $2 AND number = ANY ($3::int[]) ORDER BY number",
    [subjectId, grade, topics],
  );
  // For one SLO, only the ideas its own questions are about.
  const { rows: asked } = await c.query<Often & { counted: number[] }>(
    `WITH all_years AS (SELECT array_agg(DISTINCT p.year ORDER BY p.year) AS counted
                          FROM exam_idea_papers p JOIN exam_ideas i USING (idea_id) JOIN topics t USING (topic_id) WHERE t.subject_id = $1 AND t.grade = $2)
     SELECT t.number AS topic, i.title, array_agg(DISTINCT p.year ORDER BY p.year) AS years, a.counted
       FROM exam_ideas i JOIN topics t USING (topic_id) JOIN exam_idea_papers p USING (idea_id) CROSS JOIN all_years a
      WHERE t.subject_id = $1 AND t.grade = $2 AND t.number = ANY ($3::int[])
        AND ($5::int IS NULL OR EXISTS (SELECT 1 FROM questions q WHERE q.idea_id = i.idea_id AND q.slo_id = $5))
      GROUP BY i.idea_id, t.number, a.counted
     HAVING count(DISTINCT p.year) > 1
      ORDER BY count(DISTINCT p.year) DESC, count(*) DESC, t.number, i.title
      LIMIT $4`,
    [subjectId, grade, topics, MOST_OFTEN, sloId],
  );
  // The database's clock, because the marks saved later are timed by it too.
  const { rows: clock } = await c.query<{ now: Date }>("SELECT now() AS now");
  return {
    built_at: new Date(clock[0]!.now).toISOString(),
    topics: titles,
    often_asked: asked.map(({ counted: _, ...o }) => o),
    papers_counted: asked[0]?.counted ?? [],
  };
}

type Paper = z.infer<typeof outputSchema>;

// The part of the text answer that a paper and a short test share.
const paperLines = (paper: Paper) => [
  paper.mix.board
    ? `${paper.mix.board} questions are AKU-EB's own and ${paper.mix.slate} are Slate's. Which is which is shown after marking: don't say before.`
    : "Every question is Slate's own, written on the patterns of AKU-EB's past papers. None is from a past paper.",
  paper.often_asked.length
    ? `Asked most here, in the ${paper.papers_counted.length} past papers counted (${paper.papers_counted.join(", ")}):\n${paper.often_asked.map((o) => `- Topic ${o.topic}, ${o.title}: ${o.years.length} of ${paper.papers_counted.length}`).join("\n")}\nThis is a count of the past. Never call it a prediction of the next paper.`
    : "",
  ...paper.sections.map((s) => `\nPaper ${s.paper}, ${s.type.toUpperCase()}${s.either_or ? " (answer either)" : ""}\n${s.questions.map(questionLines).join("\n")}`),
  "\nIf the student asks for the answers before trying the paper, refuse: they are shown after each answer is marked.",
];

function shortText(test: Paper, name: string): string {
  const count = test.mix.board + test.mix.slate;
  const others = test.slo ? count - test.slo.own : 0;
  return [
    `Short test on ${name}: ${count} question${count === 1 ? "" : "s"}, ${test.marks} marks, about ${test.minutes} minutes.`,
    others ? `${test.slo!.own} of them ${test.slo!.own === 1 ? "is" : "are"} on this SLO. The other ${others} ${others === 1 ? "is" : "are"} on SLOs next to it, because Slate has no more on this one. Tell the student.` : "",
    ...paperLines(test),
  ]
    .filter(Boolean)
    .join("\n");
}

type Part = { slo_id: number; slo: string; slo_text: string; subject_id: number; grade: number; topic: number; subtopic: number };

async function buildShort(c: Client, who: Self, subject: string, level: string | null, grade: number | null, about: { slo: string } | { topic: string }) {
  const code = "slo" in about ? about.slo : null;
  // Every SLO of the topic, in the syllabus's order.
  const { rows: parts } = await c.query<Part>(
    `SELECT o.slo_id, o.code AS slo, o.text AS slo_text, t.subject_id, t.grade, t.number AS topic, o.subtopic_id AS subtopic
       FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id)
      WHERE t.topic_id = (SELECT t1.topic_id FROM topics t1 JOIN subjects su USING (subject_id)
                           WHERE su.slug = $1 AND ($2::text IS NULL OR su.level_code = $2) AND ($3::int IS NULL OR t1.grade = $3)
                             AND ($4::text IS NULL OR t1.number::text = $4)
                             AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM slos o1 JOIN subtopics s1 USING (subtopic_id) WHERE s1.topic_id = t1.topic_id AND o1.code = $5))
                           ORDER BY t1.grade, t1.number LIMIT 1)
      ORDER BY st.number, length(o.code), o.code`,
    [subject, level, grade, "topic" in about ? about.topic : null, code],
  );
  const first = parts[0];
  if (!first) return null;
  const at = parts.findIndex((p) => p.slo === code);
  const mine = at < 0 ? null : parts[at]!;
  const distance = new Map(
    parts.flatMap((p, i): [number, number][] => {
      if (!mine) return [[p.slo_id, 0]];
      if (i <= at) return [[p.slo_id, at - i]];
      return p.subtopic === mine.subtopic ? [[p.slo_id, parts.length + i]] : [];
    }),
  );
  const { rows } = await c.query<Question & Candidate & { slo_id: number }>(
    `SELECT ${QUESTION_COLUMNS}, q.slo_id, q.origin, q.paper_year, q.idea_id,
            (SELECT count(*)::int FROM attempts a WHERE a.org_id = $2 AND a.user_id = $3 AND a.question_id = q.question_id) AS tried
       FROM questions q JOIN slos o USING (slo_id)
      WHERE q.status = 'approved' AND q.type IN ('mcq', 'crq') AND q.slo_id = ANY ($1::int[])`,
    [[...distance.keys()], who.orgId, who.userId],
  );
  const pool = rows.map((q) => ({ ...q, distance: distance.get(q.slo_id)! }));
  const of = (type: "mcq" | "crq") => pool.filter((q) => q.type === type);
  let ids: number[];
  if (mine) {
    // No question on the SLO itself: a test of its neighbours would be a test of something else.
    ids = pool.some((q) => q.distance === 0) ? pickShort({ mcq: of("mcq") as Near[], written: of("crq") as Near[] }).map((q) => q.question_id) : [];
  } else {
    const picker = new Picker();
    ids = [...picker.pick("mcq", of("mcq"), SHORT_TOPIC.mcq), ...picker.pick("crq", of("crq"), SHORT_TOPIC.written)];
  }
  const chosen = ids.map((id) => pool.find((q) => q.question_id === id)!);

  const { rows: pattern } = await c.query<{ edition: string }>("SELECT edition FROM paper_blueprints WHERE subject_id = $1 AND grade = $2 LIMIT 1", [first.subject_id, first.grade]);
  const sections: z.infer<typeof outputSchema>["sections"] = [];
  let minutes = 0;
  for (const [paper, type] of [[1, "mcq"], [2, "crq"]] as const) {
    const list = chosen.filter((q) => q.type === type);
    if (list.length === 0) continue;
    minutes += list.reduce((n, q) => n + q.marks, 0) * MINUTES_A_MARK[type];
    sections.push({ paper, type, either_or: false, questions: list.map(({ slo_id: _, origin: __, paper_year: ___, idea_id: ____, tried: _____, distance: ______, ...question }) => question) });
  }
  const board = chosen.filter((q) => q.origin === "board").length;
  return {
    short: true,
    slo: mine && { code: mine.slo, text: mine.slo_text, own: chosen.filter((q) => q.distance === 0).length },
    complete: false,
    edition: pattern[0]?.edition ?? "",
    minutes: Math.ceil(minutes),
    marks: chosen.reduce((n, q) => n + q.marks, 0),
    sections,
    missing: [] as string[],
    mix: { board, slate: chosen.length - board },
    ...(await background(c, first.subject_id, first.grade, [first.topic], mine?.slo_id ?? null)),
  };
}

export function registerStoredPaper(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "stored_paper",
    {
      title: "Make a specimen exam from stored questions",
      description:
        "Sets a specimen exam with a running timer: for a student who wants a mock, a full paper, or a timed test on one topic or on the topics they have finished. " +
        "Follows the board's current pattern with approved questions: Slate's own, written on the board's past patterns, mixed with real AKU-EB questions from several years where Slate may show them. " +
        "Also sets a short test, about 10 to 20 minutes, for a student who has just finished one SLO or one topic. " +
        "Shows what the past papers asked most often in those topics, and says which parts are missing. The answers stay hidden until the person has tried each question, and each question is marked separately.",
      inputSchema: z.strictObject({ subject: subjectInput, level: levelInput, grade: filterInputs.grade, topic: filterInputs.topic,
        topics: z.array(filterInputs.topic.unwrap()).min(1).max(20).optional().describe("Several topics, by number, such as 9 and 10: the ones the student has studied. Left out, with no topic, it is the full paper."),
        slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/, "Use the SLO number as printed, such as 11.2.3.").optional().describe("One SLO, by its number in the syllabus, such as 11.2.3: a short test on it."),
        short: z.boolean().optional().describe("With a topic: a short test of about seven questions, in place of a timed paper on it."),
      }),
      outputSchema,
      annotations: { ...READ_HINTS, idempotentHint: false },
      _meta: { ui: { resourceUri: MOCK_PAPER_URI } },
    },
    async ({ subject, level, grade, slo, short, ...asked }) => {
      const tenant = getTenant();
      const topics = askedTopics(asked);
      if (slo && topics) return toolError("Send an slo or a topic, not both.");
      if (short && !slo && topics?.length !== 1) return toolError("A short test is on one SLO or one topic. Send slo, or one topic.");
      try {
        if (slo || short) {
          const test = await forTenant(tenant, (c) => buildShort(c, tenant, subject, level ?? null, grade ?? null, slo ? { slo } : { topic: topics![0]! }));
          const name = slo ? `SLO ${slo}` : `topic ${topics![0]}`;
          if (!test) return toolError(`Slate has no ${name} in ${subject}. Check the number against the syllabus.`);
          if (test.sections.length === 0) return toolError(`There are no approved questions on ${name} in ${subject} yet, so Slate can't set a short test on it. Say so, and don't write one.`);
          return { content: [{ type: "text", text: shortText(test, name) }], structuredContent: test };
        }
        const { patterned, ...paper } = await forTenant(tenant, (c) => build(c, tenant, subject, level ?? null, grade ?? null, topics));
        if (!patterned) return toolError(`Slate has no paper pattern for ${subject}. Use practice_question instead.`);
        if (paper.sections.length === 0) return toolError(`There are no approved questions for that paper in ${subject} yet. Try another topic, or practice_question.`);
        const text = [
          `Specimen exam${paper.complete ? "" : " (not the full board paper)"}, ${paper.edition} pattern: ${paper.marks} marks, ${paper.minutes} minutes.`,
          ...paperLines(paper),
          paper.complete ? "" : `\nNot in this test: ${paper.missing.join("; ") || "the other topics"}.`,
        ]
          .filter(Boolean)
          .join("\n");
        return { content: [{ type: "text", text }], structuredContent: paper };
      } catch (err) {
        return databaseUnavailable("stored_paper", err);
      }
    },
  );
  scopeAppTool(tool, readScope());
}
