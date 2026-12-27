import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { usedToday } from "../billing/enforce";
import { currentPlan } from "../billing/plans";
import { forTenant, type Self } from "../db/tenant";
import { readProfile } from "../profile";
import { sloProgress } from "../progress";
import { daysUntil, revisionPlan, weakest } from "../revision";
import { readScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable } from "./errors";
import { READ_HINTS, subjectInput } from "./inputs";
import { revisionSteps } from "./revision-plan";

// What to do next, for the start of a chat. Read-only: it counts nothing down
// and clears nothing.

const DEFAULT_WEEKS = 4;
// Enough to pick from without filling the model's context.
const WEEK_SHOWN = 10;

const outputSchema = z.object({
  exam_date: z.string().nullable().describe("The saved exam day, YYYY-MM-DD. Null when none is saved."),
  days_to_exam: z.number().nullable().describe("Null when no exam date is saved. Zero or less when the saved date has passed."),
  weakest: z.array(z.object({ subject: z.string(), grade: z.number(), slo: z.string(), attempts: z.number(), percent: z.number().nullable() })).describe("Up to three. SLOs not practised yet come first."),
  this_week: z.array(z.object({ subject: z.string(), slo: z.string(), text: z.string(), command_word: z.string(), why: z.string() })),
  this_week_more: z.number().describe("SLOs in this week's plan that are not listed."),
  waiting_question_ids: z.array(z.number()).describe("Written answers given once and still waiting to be marked."),
  calls_left_today: z.number(),
});
type Today = z.infer<typeof outputSchema>;

async function build(c: Client, who: Self & { orgId: string }, subject: string | null, now: Date): Promise<Today> {
  const profile = await readProfile(c, who);
  const examDate = profile?.exam_date ?? null;
  const days = examDate ? daysUntil(examDate, now) : null;
  const weeks = days !== null && days > 0 ? Math.ceil(days / 7) : DEFAULT_WEEKS;
  const subjects = subject ? [subject] : (profile?.subjects ?? []);

  const all: (Today["weakest"][number] & { weight: number })[] = [];
  const thisWeek: Today["this_week"] = [];
  let more = 0;
  for (const s of subjects) {
    const { steps } = await revisionSteps(c, who, s, null, profile?.grade ?? null, null);
    if (steps.length === 0) continue;
    all.push(...steps.map((x) => ({ subject: s, grade: x.grade, slo: x.slo, attempts: x.attempts, percent: x.percent, weight: x.weight })));
    const first = revisionPlan(steps, weeks, now)[0]!.slos;
    thisWeek.push(...first.slice(0, WEEK_SHOWN).map((x) => ({ subject: s, ...x })));
    more += Math.max(0, first.length - WEEK_SHOWN);
  }
  // With no class saved there is no syllabus to look in, only what was practised.
  if (subjects.length === 0) {
    for (const p of await sloProgress(c, who, {})) all.push({ subject: p.subject, grade: p.grade, slo: p.slo, attempts: p.attempts, percent: p.percent, weight: 0 });
  }

  const { rows } = await c.query<{ question_id: number }>(
    "SELECT question_id FROM marking_checks WHERE org_id = $1 AND user_id = $2 AND expires_at > now() ORDER BY question_id",
    [who.orgId, who.userId],
  );
  const plan = await currentPlan(c, who.orgId);
  const { used } = await usedToday(c, who);

  return {
    exam_date: examDate,
    days_to_exam: days,
    weakest: weakest(all, 3).map(({ weight: _, ...x }) => x),
    this_week: thisWeek,
    this_week_more: more,
    waiting_question_ids: rows.map((r) => r.question_id),
    calls_left_today: Math.max(0, plan.calls_per_day - used),
  };
}

function summary(t: Today): string {
  const exam =
    t.days_to_exam === null
      ? "No exam date is saved. set_my_profile takes exam_date."
      : t.days_to_exam > 0
        ? `${t.days_to_exam} day(s) to the exam on ${t.exam_date}.`
        : `The saved exam date, ${t.exam_date}, has passed.`;
  return [
    exam,
    t.weakest.length
      ? `Weakest SLOs:\n${t.weakest.map((w) => `- ${w.subject} class ${w.grade}, SLO ${w.slo}: ${w.percent === null ? "not practised yet" : `${w.percent}% so far`}`).join("\n")}`
      : "No SLOs to show yet.",
    t.this_week.length
      ? `This week${t.days_to_exam !== null && t.days_to_exam > 0 ? "" : ", on a four-week plan"}:\n${t.this_week.map((s) => `- ${s.subject} SLO ${s.slo} [${s.command_word}] ${s.text}`).join("\n")}${t.this_week_more ? `\n(${t.this_week_more} more this week.)` : ""}`
      : "",
    t.waiting_question_ids.length ? `Still waiting to be marked (second check_answer call): question ${t.waiting_question_ids.join(", ")}.` : "",
    `Calls left today: ${t.calls_left_today}.`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function registerToday(server: McpServer): void {
  server.registerTool(
    "today",
    {
      title: "What to do today",
      description:
        "What is next for the signed-in person, as at the start of a study chat: days to their saved exam, their three weakest SLOs (Student Learning Outcomes), " +
        "this week's SLOs, written answers still waiting to be marked, and calls left today. It changes nothing.",
      inputSchema: z.strictObject({ subject: subjectInput.optional() }),
      outputSchema,
      annotations: READ_HINTS,
      scopeChallenge: readScope(),
    },
    async ({ subject }) => {
      const tenant = getTenant();
      try {
        const out = await forTenant(tenant, (c) => build(c, tenant, subject ?? null, new Date()));
        return { content: [{ type: "text", text: summary(out) }], structuredContent: out };
      } catch (err) {
        return databaseUnavailable("today", err);
      }
    },
  );
}
