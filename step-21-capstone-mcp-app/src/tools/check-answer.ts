import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { forTenant, type Self } from "../db/tenant";
import { brief, trapsFor } from "../marking/brief";
import { loadScheme } from "../marking/load";
import { answerHash, answerOnly, mark, plain, verdictProblems } from "../marking/mark";
import { writeScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { PRACTICE_URI } from "../ui/widgets";
import { saveRecords } from "../answers";
import { databaseUnavailable, toolError, type ToolError } from "./errors";

// An MCQ is marked in one call, against its key. A written answer takes two: the
// first hands the assistant the mark points and the subject's marking rules, the
// second brings back which points the answer earns, quoting the student. The
// server checks the quotes, applies the rules and does the adding
// (src/marking/mark.ts). It works the same with or without the examiner skill.

const quote = z.string().trim().min(2).max(300);
const inputSchema = z.strictObject({
  question_id: z.number().int().positive().describe("The question's ID, as given with the question."),
  answer: z.string().trim().min(1).max(4000).describe("The person's own answer, word for word. For an MCQ, the option letter."),
  awards: z
    .array(
      z.strictObject({
        point_id: z.number().int(),
        quote: quote.describe("The person's words that earn this point."),
        carried: z.boolean().optional().describe("True when the point follows correctly from the person's own earlier mistake."),
      }),
    )
    .max(30)
    .optional()
    .describe("Second call only, for a written answer: the mark points the answer earns. An empty list means none."),
  contradictions: z
    .array(z.strictObject({ point_id: z.number().int(), quote: quote.describe("The person's words that say the opposite of this point.") }))
    .max(30)
    .optional()
    .describe("Second call only."),
  off_target: z.boolean().optional().describe("Second call only: true when the answer is about something else altogether."),
  traps: z
    .array(z.strictObject({ trap_id: z.string().max(60), quote: quote.describe("The person's words that show it.") }))
    .max(10)
    .optional()
    .describe("Second call only: the common traps the answer falls into."),
});

const outputSchema = z.object({
  status: z.enum(["marked", "award_points"]).describe("award_points: nothing is saved yet, and a second call with awards finishes the marking. marked: the attempt is saved."),
  label: z.literal("Practice estimate, not a grade"),
  scheme: z.enum(["approved", "draft"]).describe("draft: nobody has approved this question's mark scheme yet."),
  marking_brief: z.string().nullable().describe("Before marking a written answer: the question, its mark points, the marking rules and the common traps."),
  marks_awarded: z.number().nullable(),
  marks_total: z.number(),
  correct_option: z.string().nullable(),
  explanation: z.string().nullable(),
  points: z
    .array(
      z.object({
        point_id: z.number(),
        part: z.string().nullable(),
        text: z.string(),
        marks: z.number(),
        marks_awarded: z.number(),
        outcome: z.enum(["earned", "lost", "extra"]).describe("extra: right, but the marks for its group were already earned."),
        rule: z.string().describe("The marking rule that decided it."),
        why: z.string(),
        quote: z.string().nullable(),
      }),
    )
    .describe("Every mark point, once a written answer is marked."),
  limits: z.array(z.object({ rule: z.string(), why: z.string() })).describe("Rules that lowered the total as a whole."),
  traps: z.array(z.object({ trap_id: z.string(), text: z.string(), fix: z.string(), quote: z.string() })),
  model_answer: z
    .array(z.object({ text: z.string(), pages: z.array(z.object({ book: z.string(), chapter: z.string(), pages: z.string() })) }))
    .describe("Points that would earn the marks, each with the approved book pages that support it."),
});
type Output = z.infer<typeof outputSchema>;

type Head = { type: "mcq" | "crq" | "erq"; marks: number; status: string; key: string | null; why: string | null; stem: string; key_text: string | null; subject: string; grade: number; slo: string; options: { label: string; text: string }[] };

const empty = { label: "Practice estimate, not a grade" as const, marking_brief: null, marks_awarded: null, correct_option: null, explanation: null, points: [], limits: [], traps: [], model_answer: [] };

async function saveAttempt(c: Client, who: Self, question: number, marks: number, kept: { head: Head; answer: string; right: string | null; feedback: string | null }): Promise<void> {
  await c.query("INSERT INTO attempts (org_id, user_id, question_id, marks_awarded) VALUES ($1, $2, $3, $4)", [who.orgId, who.userId, question, marks]);
  // The student's own words are kept too, for 12 months, so they can find the mistake later.
  const { head } = kept;
  const stem = head.options.length ? `${head.stem}\n${head.options.map((o) => `${o.label}. ${o.text}`).join("\n")}` : head.stem;
  await saveRecords(c, who, [
    { source: "practice", subject: head.subject, grade: head.grade, slo: head.slo, question_type: head.type, stem, my_answer: kept.answer, right_answer: kept.right, feedback: kept.feedback, marks_awarded: marks, marks_total: head.marks },
  ]);
}

async function check(c: Client, who: Self, input: z.infer<typeof inputSchema>): Promise<{ out: Output; text: string } | ToolError> {
  const { question_id: id, answer, awards } = input;
  const head = (
    await c.query<Head>(
      `SELECT q.type, q.marks, q.status, k.label AS key, k.text AS key_text, q.stem,
              su.slug AS subject, t.grade::int AS grade, o.code AS slo,
              (SELECT why_wrong FROM question_options w WHERE w.question_id = q.question_id AND w.label = upper($2)) AS why,
              coalesce((SELECT json_agg(json_build_object('label', x.label, 'text', x.text) ORDER BY x.label) FROM question_options x WHERE x.question_id = q.question_id), '[]') AS options
         FROM questions q
         JOIN slos o USING (slo_id) JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
         LEFT JOIN question_options k ON k.question_id = q.question_id AND k.is_key
        WHERE q.question_id = $1`,
      [id, answer.slice(0, 1)],
    )
  ).rows[0];
  if (!head) return toolError(`Slate has no question ${id}. Get one with practice_question.`);
  const scheme = head.status === "approved" ? ("approved" as const) : ("draft" as const);

  if (head.type === "mcq") {
    const choice = /^\s*([A-Da-d])(?![A-Za-z])/.exec(answer)?.[1]?.toUpperCase();
    if (!choice) return toolError("For an MCQ send only the option letter the person chose: A, B, C or D. Nothing was saved.");
    const marks = choice === head.key ? head.marks : 0;
    await saveAttempt(c, who, id, marks, { head, answer: choice, right: head.key ? `${head.key}. ${head.key_text ?? ""}`.trim() : null, feedback: marks ? null : head.why });
    const out: Output = { ...empty, scheme, status: "marked", marks_awarded: marks, marks_total: head.marks, correct_option: head.key, explanation: marks ? null : head.why };
    return { out, text: summary(out) };
  }

  const loaded = await loadScheme(c, id);
  if (!loaded || loaded.scheme.points.length === 0) return toolError(`Question ${id} has no mark points yet, so it can't be marked. Ask for another question.`);
  const hash = await answerHash(answer);
  await c.query("DELETE FROM marking_checks WHERE org_id = $1 AND user_id = $2 AND expires_at < now()", [who.orgId, who.userId]);
  const pending = (
    await c.query<{ answer_hash: string }>("SELECT answer_hash FROM marking_checks WHERE org_id = $1 AND user_id = $2 AND question_id = $3 FOR UPDATE", [who.orgId, who.userId, id])
  ).rows[0];
  // The points have been shown for one answer, so only that answer is marked.
  if (pending && pending.answer_hash !== hash) {
    return toolError(`Question ${id} is still waiting to be marked on the person's first answer. Call check_answer with that same answer and your awards.`);
  }

  if (awards === undefined || !pending) {
    await c.query(
      `INSERT INTO marking_checks (org_id, user_id, question_id, answer_hash, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour')
       ON CONFLICT (org_id, user_id, question_id) DO NOTHING`,
      [who.orgId, who.userId, id, hash],
    );
    const guide = brief(loaded.asked, loaded.scheme, loaded.config);
    return {
      out: { ...empty, scheme, status: "award_points", marking_brief: guide, marks_total: head.marks },
      text: `Not marked yet, and nothing is saved.\n\n${guide}\n\nThen call check_answer again with the same answer and awards, plus contradictions, off_target and traps where they apply.`,
    };
  }

  const verdict = { awards, contradictions: input.contradictions, off_target: input.off_target };
  const problems = verdictProblems(answer, loaded.scheme, verdict);
  if (problems.length) return toolError(`Nothing was saved: ${problems.join("; ")}. Quote the person's exact words, or leave the point out.`);

  const result = mark(answer, loaded.scheme, verdict, loaded.config.rules);
  const said = answerOnly(answer);
  const traps = trapsFor(loaded.config, loaded.asked).flatMap((t) => {
    // A trap is reported only with words that really are in the answer.
    const hit = input.traps?.find((x) => x.trap_id === t.id && said.includes(plain(x.quote)));
    return hit ? [{ trap_id: t.id, text: t.text, fix: t.fix, quote: hit.quote }] : [];
  });
  await c.query("DELETE FROM marking_checks WHERE org_id = $1 AND user_id = $2 AND question_id = $3", [who.orgId, who.userId, id]);
  const lost = result.points.filter((p) => p.outcome === "lost").map((p) => `${p.point.text} (${p.point.marks - p.marks} lost). ${p.why}`);
  await saveAttempt(c, who, id, result.marks, {
    head,
    answer,
    right: loaded.model.map((m) => m.text).join("; ") || null,
    feedback: [...lost, ...result.limits.map((l) => l.why)].join(" ") || null,
  });
  const out: Output = {
    ...empty,
    scheme,
    status: "marked",
    marks_awarded: result.marks,
    marks_total: head.marks,
    points: result.points.map((p) => ({ point_id: p.point.id, part: p.point.part, text: p.point.text, marks: p.point.marks, marks_awarded: p.marks, outcome: p.outcome, rule: p.rule, why: p.why, quote: p.quote })),
    limits: result.limits,
    traps,
    model_answer: loaded.model,
  };
  return { out, text: summary(out) };
}

function summary(o: Output): string {
  return [
    `${o.label}: ${o.marks_awarded}/${o.marks_total}. Saved to their progress, with their answer so they can review it later.`,
    o.scheme === "draft" ? "This question's mark scheme is a draft: nobody has approved it yet." : "",
    o.correct_option ? `Correct option: ${o.correct_option}.` : "",
    o.explanation ?? "",
    ...o.points.map((p) => `- ${p.outcome}${p.part ? `, part ${p.part}` : ""} (${p.marks_awarded}/${p.marks}): ${p.text}. ${p.why} [${p.rule}]`),
    ...o.limits.map((l) => `- total lowered: ${l.why} [${l.rule}]`),
    ...o.traps.map((t) => `Trap: ${t.text} They wrote "${t.quote}". ${t.fix}`),
    o.model_answer.length
      ? `Model answer, from the approved book pages only:\n${o.model_answer.map((m) => `- ${m.text} (${m.pages.map((p) => `${p.book}, ${p.chapter}, PDF page ${p.pages}`).join("; ")})`).join("\n")}`
      : o.points.length
        ? "No approved book page supports these points yet, so there is no model answer."
        : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function registerCheckAnswer(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "check_answer",
    {
      title: "Check my answer",
      description:
        "Marks the person's own answer to a practice question, point by point with the rule behind each, and saves the mark to their progress. Only send words the person wrote. " +
        "An MCQ is marked at once. A written answer takes two calls: the first returns the mark points and marking rules, the second carries the same answer with the awards and saves the marks.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: PRACTICE_URI } },
    },
    async (input) => {
      const tenant = getTenant();
      try {
        const done = await forTenant(tenant, (c) => check(c, tenant, input));
        if ("isError" in done) return done;
        return { content: [{ type: "text", text: done.text }], structuredContent: done.out };
      } catch (err) {
        return databaseUnavailable("check_answer", err);
      }
    },
  );
  scopeAppTool(tool, writeScope());
}
