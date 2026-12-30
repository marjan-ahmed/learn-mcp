import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { slosOf } from "../content";
import { forTenant, type Self } from "../db/tenant";
import { readProfile } from "../profile";
import { practiceStates, readyForSpecimen } from "../practice";
import { filterInputs, sloProgress } from "../progress";
import { daysUntil, revisionPlan } from "../revision";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { PROGRESS_URI } from "../ui/widgets";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, READ_HINTS, subjectInput } from "./inputs";

const outputSchema = z.object({
  weeks: z.array(
    z.object({
      week: z.number(),
      starts: z.string().describe("The week's first day, YYYY-MM-DD."),
      periods: z.number().nullable().describe("Class periods the pacing guide gives this week's SLOs. Null when no guide is loaded."),
      slos: z.array(z.object({ slo: z.string(), text: z.string(), command_word: z.string(), why: z.string() })),
    }),
  ),
  exam_date: z.string().nullable().describe("The exam day the plan runs to, YYYY-MM-DD. Null for a four-week plan with no date."),
  spare_weeks: z.number().describe("Weeks left free at the end, before the exam."),
  topics_without_content: z.array(z.number()).describe("Topics in the board's paper that Slate has no SLOs for yet, so the plan leaves them out."),
  specimen_topics: z.array(z.number()).describe("Three or more topics the person has practised, enough for a specimen exam on them. Empty when there are fewer."),
  paced: z.boolean().describe("True when the weeks are sized by AKU-EB's pacing guide, false when the SLOs are only shared out evenly."),
});

const DEFAULT_WEEKS = 4;

// One subject's examined SLOs with the person's marks, as the plan needs them.
export async function revisionSteps(c: Client, who: Self, subject: string, level: string | null, grade: number | null, topic: string | null) {
  const slos = (await slosOf(c, { subject, level, grade, topic })).filter((s) => s.examined);
  const done = await sloProgress(c, who, { subject, grade: grade ?? undefined, topic: topic ?? undefined });
  const practice = await practiceStates(c, who, { subject, grade: grade ?? undefined, topic: topic ?? undefined });
  const { rows: weights } = await c.query<{ topic: number; grade: number; marks: number }>(
    `SELECT t.number AS topic, t.grade, sum(s.question_count * s.marks_each)::int AS marks
       FROM blueprint_section_topics x
       JOIN blueprint_sections s USING (section_id)
       JOIN topics t USING (topic_id)
       JOIN subjects su USING (subject_id)
      WHERE su.slug = $1
      GROUP BY t.number, t.grade`,
    [subject],
  );
  const { rows: pacing } = await c.query<{ slo_id: number; periods: number }>(
    `SELECT o.slo_id, p.periods::float8 / count(*) OVER (PARTITION BY o.subtopic_id, p.guide_edition) AS periods
       FROM pacing p JOIN slos o USING (subtopic_id)
      WHERE o.slo_id = ANY ($1::int[])
        AND p.guide_edition = (SELECT max(l.guide_edition) FROM pacing l WHERE l.subtopic_id = p.subtopic_id)`,
    [slos.map((s) => s.slo_id)],
  );
  const steps = slos.map((s) => {
    const p = done.find((d) => d.slo === s.code && d.level === s.level_code && d.grade === s.grade);
    const inTopic = slos.filter((o) => o.grade === s.grade && o.topic === s.topic).length;
    return {
      slo: s.code,
      grade: s.grade,
      topic: s.topic,
      text: s.text,
      command_word: s.command_word,
      attempts: p?.attempts ?? 0,
      percent: p?.percent ?? null,
      // A topic the paper pattern doesn't mention still counts a little.
      weight: (weights.find((w) => w.topic === s.topic && w.grade === s.grade)?.marks ?? 1) / inTopic,
      periods: pacing.find((p) => p.slo_id === s.slo_id)?.periods ?? null,
      weak_results: practice.find((x) => x.slo === s.code && x.grade === s.grade)?.weak_results,
    };
  });
  const absent = weights.filter((w) => slos.some((s) => s.grade === w.grade) && !slos.some((s) => s.grade === w.grade && s.topic === w.topic));
  // A plan for one topic isn't missing the others.
  return { steps, absent: topic ? [] : [...new Set(absent.map((w) => w.topic))].sort((a, b) => a - b) };
}

export function registerRevisionPlan(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "revision_plan",
    {
      title: "Plan my revision",
      description:
        "Plans the time left before an exam: for a student who gives an exam date or the weeks left, wants a study plan or timetable, or asks what to study next. " +
        "Sets out a subject's examined SLOs week by week for the signed-in person: weakest and worth most first, each week sized by AKU-EB's pacing guide when it is loaded. " +
        "Uses their own practice marks, and puts first an SLO that was weak in two short tests.",
      inputSchema: z.strictObject({
        subject: subjectInput,
        level: levelInput,
        grade: filterInputs.grade,
        topic: filterInputs.topic,
        exam_date: z.iso.date().optional().describe("The exam day as YYYY-MM-DD. Without it the saved exam date counts, or four weeks when none is saved or it has passed."),
      }),
      outputSchema,
      annotations: READ_HINTS,
      _meta: { ui: { resourceUri: PROGRESS_URI } },
    },
    async ({ subject, level, grade, topic, exam_date }) => {
      const tenant = getTenant();
      const now = new Date();
      if (exam_date && daysUntil(exam_date, now) < 1) return toolError("That exam date has passed. Send a later exam_date, or leave it out.");
      try {
        const { steps: slos, absent, saved } = await forTenant(tenant, async (c) => ({
          ...(await revisionSteps(c, tenant, subject, level ?? null, grade ?? null, topic ?? null)),
          // The same date today counts down to.
          saved: exam_date ? null : ((await readProfile(c, tenant))?.exam_date ?? null),
        }));
        const passed = saved !== null && daysUntil(saved, now) < 1;
        const until = exam_date ?? (passed ? null : saved);
        const days = until ? daysUntil(until, now) : DEFAULT_WEEKS * 7;
        if (slos.length === 0) return toolError(`Slate has no examined SLOs for that in ${subject}. Call find_slo to see what there is.`);
        const total = Math.ceil(days / 7);
        const weeks = revisionPlan(slos, total, now);
        const spare = total - weeks.at(-1)!.week;
        const paced = weeks[0]!.periods !== null;
        const specimen = readyForSpecimen(slos.filter((s) => s.attempts > 0 || s.weak_results !== undefined));
        const text = [
          `Revision plan over ${total} week(s)${until ? `, up to the exam on ${until}${exam_date ? "" : ", the saved date"}` : ""}.`,
          passed ? `The saved exam date, ${saved}, has passed, so this is a four-week plan. Ask for the new date.` : "",
          !until && !passed ? "No exam date is saved, so this is a four-week plan. Ask when the exam is." : "",
          absent.length ? `Slate has no content yet for topics ${absent.join(", ")}, which are also in the board's paper. This plan leaves them out: tell the student to plan those from their textbook too.` : "",
          spare ? `The last ${spare} week(s) are free, for mock papers and going over weak SLOs.` : "",
          specimen.length ? `The student has practised topics ${specimen.join(", ")}. Suggest a specimen exam on those as a next step, and call mock_paper with those topics only if they say yes.` : "",
          paced ? "" : "No pacing guide is loaded for this, so the SLOs are shared out evenly.",
          ...weeks.map((w) => `\nWeek ${w.week}, from ${w.starts}${w.periods === null ? "" : ` (about ${w.periods} class periods)`}\n${w.slos.map((s) => `- ${s.slo} [${s.command_word}] ${s.text} (${s.why})`).join("\n")}`),
        ].filter(Boolean).join("\n");
        return { content: [{ type: "text", text }], structuredContent: { weeks, exam_date: until, spare_weeks: spare, topics_without_content: absent, specimen_topics: specimen, paced } };
      } catch (err) {
        return databaseUnavailable("revision_plan", err);
      }
    },
  );
  scopeAppTool(tool, readScope());
}
