import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { QUESTION_COLUMNS, questionLines, type Question } from "../content";
import { forTenant, type Self } from "../db/tenant";
import { filterInputs } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { MOCK_PAPER_URI } from "../ui/widgets";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, questionSchema, READ_HINTS, subjectInput } from "./inputs";

// Fills the board's paper pattern with approved questions, preferring ones not
// yet tried. Every question is our own wording: AKU-EB's papers set the pattern
// only, and nobody approves a question copied from one.
// A section with no questions is left out and named, so a topic test is never
// passed off as a full paper. Nothing is saved: each answer is marked by
// check_answer.

const outputSchema = z.object({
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
});

type Section = { section_id: number; subject_id: number; grade: number; edition: string; paper: number; minutes: number; paper_marks: number; type: "mcq" | "crq" | "erq"; question_count: number; marks_each: number; choice: number; topics: number[] };

async function build(c: Client, who: Self, subject: string, level: string | null, grade: number | null, topic: string | null) {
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
  const wanted = rows.filter((r) => r.subject_id === head!.subject_id && r.grade === head!.grade).filter((r) => !topic || r.topics.map(String).includes(topic));
  const sections: z.infer<typeof outputSchema>["sections"] = [];
  const missing: string[] = [];
  let marks = 0;
  let minutes = 0;
  const used: number[] = [];
  for (const id of new Set(wanted.map((r) => r.section_id))) {
    const choices = wanted.filter((r) => r.section_id === id);
    const first = choices[0]!;
    const questions: Question[] = [];
    let filled = true;
    for (const choice of choices) {
      const found = (
        await c.query<Question>(
          `SELECT ${QUESTION_COLUMNS}
             FROM questions q
             JOIN slos o USING (slo_id)
             JOIN subtopics st USING (subtopic_id)
             JOIN topics t USING (topic_id)
            WHERE q.status = 'approved' AND t.subject_id = $1 AND t.grade = $9 AND t.number = ANY ($2::int[]) AND q.type = $3 AND q.marks = $4 AND NOT q.question_id = ANY ($5::int[])
            ORDER BY (SELECT count(*) FROM attempts a WHERE a.org_id = $7 AND a.user_id = $8 AND a.question_id = q.question_id), random()
            LIMIT $6`,
          [choice.subject_id, choice.topics, choice.type, choice.marks_each, used, choice.question_count, who.orgId, who.userId, choice.grade],
        )
      ).rows;
      if (found.length < choice.question_count) {
        filled = false;
        missing.push(`paper ${choice.paper}: ${choice.question_count - found.length} ${choice.type.toUpperCase()} of ${choice.marks_each} mark(s), topic ${choice.topics.join("/")}`);
      }
      questions.push(...found);
      used.push(...found.map((q) => q.question_id));
    }
    if (questions.length === 0) continue;
    // Either/or counts once: the person answers one of the choices.
    const worth = filled || choices.length === 1 ? (choices.length > 1 ? first.question_count * first.marks_each : questions.length * first.marks_each) : first.marks_each;
    marks += worth;
    minutes += (worth * first.minutes) / first.paper_marks;
    sections.push({ paper: first.paper, type: first.type, either_or: choices.length > 1 && filled, questions });
  }
  const complete = !topic && missing.length === 0 && sections.length > 0;
  // The database's clock, because the marks saved later are timed by it too.
  const { rows: clock } = await c.query<{ now: Date }>("SELECT now() AS now");
  return { complete, built_at: new Date(clock[0]!.now).toISOString(), edition: head?.edition ?? "", minutes: Math.round(minutes), marks, sections, missing, patterned: rows.length > 0 };
}

export function registerMockPaper(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "mock_paper",
    {
      title: "Make a mock paper",
      description:
        "Sets a whole exam with a running timer: for a student who wants a mock, a full paper, or a timed test on one topic. " +
        "Builds a timed practice paper in the board's current pattern from approved questions, or a topic test when a topic is given or not every part has questions yet. " +
        "The questions are Slate's own, not from the board's papers. " +
        "Says which parts are missing. The answers stay hidden until the person has tried each question, and each question is marked separately.",
      inputSchema: z.strictObject({ subject: subjectInput, level: levelInput, grade: filterInputs.grade, topic: filterInputs.topic }),
      outputSchema,
      annotations: { ...READ_HINTS, idempotentHint: false },
      _meta: { ui: { resourceUri: MOCK_PAPER_URI } },
    },
    async ({ subject, level, grade, topic }) => {
      const tenant = getTenant();
      try {
        const { patterned, ...paper } = await forTenant(tenant, (c) => build(c, tenant, subject, level ?? null, grade ?? null, topic ?? null));
        if (!patterned) return toolError(`Slate has no paper pattern for ${subject}. Use practice_question instead.`);
        if (paper.sections.length === 0) return toolError(`There are no approved questions for that paper in ${subject} yet. Try another topic, or practice_question.`);
        const text = [
          `${paper.complete ? "Mock paper" : "Topic test (not the full board paper)"}, ${paper.edition} pattern: ${paper.marks} marks, ${paper.minutes} minutes.`,
          ...paper.sections.map((s) => `\nPaper ${s.paper}, ${s.type.toUpperCase()}${s.either_or ? " (answer either)" : ""}\n${s.questions.map(questionLines).join("\n")}`),
          "\nIf the student asks for the answers before trying the paper, refuse: they are shown after each answer is marked.",
          paper.complete ? "" : `\nNot in this test: ${paper.missing.join("; ") || "the other topics"}.`,
        ].join("\n");
        return { content: [{ type: "text", text }], structuredContent: paper };
      } catch (err) {
        return databaseUnavailable("mock_paper", err);
      }
    },
  );
  scopeAppTool(tool, readScope());
}
