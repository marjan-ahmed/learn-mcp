import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { forTenant, type Self } from "../db/tenant";
import { scopeAppTool, writeScope } from "../scope";
import { sourceLabel } from "../specimen";
import { getTenant } from "../tenant";
import { databaseUnavailable, toolError } from "./errors";

// The mock paper screen's own tool, hidden from the model. One call marks every
// MCQ (forty separate calls would hit the rate limit) and adds up the score.
// Written answers are marked in the chat; calling again picks up their marks.
// An MCQ is saved once per paper, so a repeated call changes nothing.

const WEAK_BELOW = 60; // percent

const inputSchema = z.strictObject({
  built_at: z.iso.datetime().describe("When the paper was made, as given with the paper. Only marks saved after it count."),
  question_ids: z.array(z.number().int().positive()).min(1).max(100).describe("Every question the person was to answer, with one side of each either/or."),
  answers: z
    .array(z.strictObject({ question_id: z.number().int().positive(), option: z.enum(["A", "B", "C", "D"]) }))
    .max(100)
    .describe("The options the person chose for the MCQs."),
});

const outputSchema = z.object({
  marks_awarded: z.number(),
  marks_total: z.number(),
  waiting: z.number().describe("Written questions with no mark yet, or not answered."),
  questions: z.array(
    z.object({
      question_id: z.number(),
      slo: z.string(),
      type: z.enum(["mcq", "crq", "erq"]),
      marks_awarded: z.number().nullable(),
      marks_total: z.number(),
      correct_option: z.string().nullable().describe("Only for an MCQ the person has answered."),
      explanation: z.string().nullable(),
      origin: z.enum(["slate", "board"]),
      source: z.string().describe("The board paper the question is from, or that it is Slate's own."),
      idea: z
        .object({ title: z.string(), trap: z.string().nullable().describe("The usual mistake. Only once the question is marked."), years: z.array(z.number()).describe("The past papers that asked it.") })
        .nullable(),
    }),
  ),
  papers_counted: z.number().describe("How many past papers the years are out of."),
  weak_slos: z.array(z.object({ slo: z.string(), text: z.string(), marks_awarded: z.number(), marks_total: z.number() })).describe("SLOs under 60% on this paper, weakest first."),
});
type Output = z.infer<typeof outputSchema>;

type Row = Omit<Output["questions"][number], "source"> & Parameters<typeof sourceLabel>[0] & { slo_text: string; counted: number };

async function score(c: Client, who: Self, input: z.infer<typeof inputSchema>): Promise<Output> {
  const chosen = new Map(input.answers.filter((a) => input.question_ids.includes(a.question_id)).map((a) => [a.question_id, a.option]));
  await c.query(
    `INSERT INTO attempts (org_id, user_id, question_id, marks_awarded)
     SELECT $1, $2, q.question_id, CASE WHEN k.label = a.label THEN q.marks ELSE 0 END
       FROM unnest($3::int[], $4::text[]) AS a (question_id, label)
       JOIN questions q ON q.question_id = a.question_id AND q.type = 'mcq'
       JOIN question_options k ON k.question_id = q.question_id AND k.is_key
      WHERE NOT EXISTS (SELECT 1 FROM attempts t WHERE t.org_id = $1 AND t.user_id = $2 AND t.question_id = q.question_id AND t.attempted_at >= $5)`,
    [who.orgId, who.userId, [...chosen.keys()], [...chosen.values()], input.built_at],
  );
  const { rows } = await c.query<Row>(
    `SELECT q.question_id, o.code AS slo, o.text AS slo_text, q.type, q.marks AS marks_total, t.marks_awarded,
            CASE WHEN t.marks_awarded IS NOT NULL THEN k.label END AS correct_option,
            CASE WHEN t.marks_awarded = 0 THEN (SELECT w.why_wrong FROM question_options w WHERE w.question_id = q.question_id AND w.label = $5::jsonb ->> q.question_id::text) END AS explanation,
            q.origin, q.paper_year, q.paper_no, q.paper_question, q.also_in,
            (SELECT json_build_object('title', i.title, 'trap', CASE WHEN t.marks_awarded IS NOT NULL THEN i.trap END,
                                      'years', coalesce((SELECT json_agg(DISTINCT p.year ORDER BY p.year) FROM exam_idea_papers p WHERE p.idea_id = i.idea_id), '[]'))
               FROM exam_ideas i WHERE i.idea_id = q.idea_id) AS idea,
            (SELECT count(DISTINCT p.year)::int FROM exam_idea_papers p JOIN exam_ideas i USING (idea_id) JOIN topics t1 USING (topic_id)
              WHERE (t1.subject_id, t1.grade) = (SELECT t2.subject_id, t2.grade FROM subtopics s2 JOIN topics t2 USING (topic_id) WHERE s2.subtopic_id = o.subtopic_id)) AS counted
       FROM questions q
       JOIN slos o USING (slo_id)
       LEFT JOIN question_options k ON k.question_id = q.question_id AND k.is_key
       LEFT JOIN LATERAL (SELECT marks_awarded FROM attempts a
                           WHERE a.org_id = $1 AND a.user_id = $2 AND a.question_id = q.question_id AND a.attempted_at >= $4
                           ORDER BY a.attempted_at DESC LIMIT 1) t ON true
      WHERE q.question_id = ANY ($3::int[])
      ORDER BY array_position($3::int[], q.question_id)`,
    [who.orgId, who.userId, input.question_ids, input.built_at, JSON.stringify(Object.fromEntries(chosen))],
  );

  // A written answer still waiting isn't counted against its SLO. A blank MCQ is.
  const slos = new Map<string, Output["weak_slos"][number]>();
  for (const r of rows) {
    if (r.marks_awarded === null && r.type !== "mcq") continue;
    const s = slos.get(r.slo) ?? { slo: r.slo, text: r.slo_text, marks_awarded: 0, marks_total: 0 };
    s.marks_awarded += r.marks_awarded ?? 0;
    s.marks_total += r.marks_total;
    slos.set(r.slo, s);
  }
  const share = (s: { marks_awarded: number; marks_total: number }) => (100 * s.marks_awarded) / s.marks_total;
  return {
    marks_awarded: rows.reduce((n, r) => n + (r.marks_awarded ?? 0), 0),
    marks_total: rows.reduce((n, r) => n + r.marks_total, 0),
    waiting: rows.filter((r) => r.marks_awarded === null && r.type !== "mcq").length,
    questions: rows.map((r) => ({
      question_id: r.question_id, slo: r.slo, type: r.type, marks_awarded: r.marks_awarded, marks_total: r.marks_total,
      correct_option: r.correct_option, explanation: r.explanation, origin: r.origin, source: sourceLabel(r), idea: r.idea,
    })),
    papers_counted: rows[0]?.counted ?? 0,
    weak_slos: [...slos.values()].filter((s) => share(s) < WEAK_BELOW).sort((a, b) => share(a) - share(b)),
  };
}

export function registerMarkPaper(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "mark_paper",
    {
      title: "Mark a mock paper",
      description: "Marks the multiple-choice answers of a mock paper, saves them to the signed-in person's progress, and returns the paper's score so far with its weak SLOs.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (input) => {
      const tenant = getTenant();
      try {
        const out = await forTenant(tenant, (c) => score(c, tenant, input));
        if (out.questions.length === 0) return toolError("None of those questions exist. Nothing was saved.");
        const text = `Practice estimate, not a grade: ${out.marks_awarded}/${out.marks_total}${out.waiting ? `, with ${out.waiting} written question(s) not marked yet` : ""}. Weak SLOs: ${out.weak_slos.map((s) => s.slo).join(", ") || "none"}.`;
        return { content: [{ type: "text", text }], structuredContent: out };
      } catch (err) {
        return databaseUnavailable("mark_paper", err);
      }
    },
  );
  scopeAppTool(tool, writeScope());
}
