import type { Client } from "pg";
import { z } from "zod";
import { partName } from "./class-lock";
import type { Self } from "./db/tenant";

// Progress is worked out from the attempts table, never stored, so it can't
// disagree with the attempts. The queries name the org and the person
// themselves; row-level security is the second wall behind them.

export const LEVELS = ["ssc", "hssc"] as const;

// How every tool names a part of the syllabus. Any AKU-EB subject fits.
export const filterInputs = {
  subject: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,39}$/, "Use the subject's short name, such as chemistry.")
    .optional()
    .describe("Only this subject, by its short name in lower case, such as chemistry. Leave out for every subject."),
  grade: z.number().int().min(9).max(12).optional().describe("Only this part: 9 is SSC Part I, 10 is SSC Part II, 11 is HSSC Part I, 12 is HSSC Part II."),
  topic: z.string().trim().min(1).max(20).optional().describe("Only this topic, by its number in the syllabus, such as 11."),
};
// The topics a call names: one as topic, or several as topics (mock_paper).
export function askedTopics(args: Record<string, unknown>): string[] | null {
  const list = [args.topic, ...(Array.isArray(args.topics) ? args.topics : [])].filter((t): t is string => typeof t === "string");
  return list.length ? list : null;
}
export type Filter = { subject?: string; grade?: number; topic?: string };

export const SloProgressSchema = z.object({
  level: z.enum(LEVELS),
  grade: z.number(),
  subject: z.string(),
  topic: z.string(),
  slo: z.string().describe("The SLO number in the syllabus."),
  attempts: z.number(),
  marks_awarded: z.number(),
  marks_total: z.number(),
  percent: z.number(),
  last_attempt: z.string().describe("ISO 8601 time."),
});
export type SloProgress = z.infer<typeof SloProgressSchema>;

export const MAX_SLOS = 100;

export const ElsewhereSchema = z.object({ subject: z.string(), grade: z.number(), part: z.string(), slos: z.number().describe("SLOs with marks or a short test result.") });
export type Elsewhere = z.infer<typeof ElsewhereSchema>;

// Marks and short tests outside the part and subject asked for, so an empty list is
// never taken for "nothing saved" after a student moves up or drops a subject.
export async function progressElsewhere(client: Client, who: Self, f: Filter): Promise<Elsewhere[]> {
  if (f.grade === undefined && f.subject === undefined) return [];
  const { rows } = await client.query<Omit<Elsewhere, "part">>(
    `SELECT su.slug AS subject, t.grade::int, count(*)::int AS slos
       FROM (SELECT slo_id FROM progress WHERE org_id = $1 AND user_id = $2
             UNION SELECT slo_id FROM practice_states WHERE org_id = $1 AND user_id = $2) mine
       JOIN slos USING (slo_id) JOIN subtopics USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
      WHERE NOT (($3::text IS NULL OR su.slug = $3) AND ($4::int IS NULL OR t.grade = $4))
      GROUP BY su.slug, t.grade ORDER BY t.grade, su.slug`,
    [who.orgId, who.userId, f.subject ?? null, f.grade ?? null],
  );
  return rows.map((r) => ({ ...r, part: partName(r.grade) }));
}

const FILTER = "($3::text IS NULL OR subject = $3) AND ($4::int IS NULL OR grade = $4) AND ($5::text IS NULL OR topic::text = $5)";

// One person's marks by SLO, weakest first, from the progress view.
export async function sloProgress(client: Client, who: Self, filter: Filter): Promise<SloProgress[]> {
  const { rows } = await client.query<SloProgress>(
    `SELECT level_code AS level, grade, subject, topic::text AS topic, slo, attempts, marks_awarded, marks_total,
            round(100.0 * marks_awarded / marks_total)::int AS percent,
            to_char(last_attempt AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_attempt
       FROM progress
      WHERE org_id = $1 AND user_id = $2 AND ${FILTER}
      ORDER BY percent, attempts DESC, level, grade, subject, topic::int, slo
      LIMIT ${MAX_SLOS + 1}`,
    [who.orgId, who.userId, filter.subject ?? null, filter.grade ?? null, filter.topic ?? null],
  );
  return rows;
}

export function sloLine(p: SloProgress): string {
  return `- ${p.subject}, ${partName(p.grade)}, SLO ${p.slo} (topic ${p.topic}): ${p.marks_awarded}/${p.marks_total} marks (${p.percent}%) over ${p.attempts} attempt${p.attempts === 1 ? "" : "s"}`;
}
