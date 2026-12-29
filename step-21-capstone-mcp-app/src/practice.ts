import type { Client } from "pg";
import { z } from "zod";
import type { Self } from "./db/tenant";
import type { Filter } from "./progress";

// How a student is doing on an SLO in the tests their assistant writes. Nobody has
// checked those questions, so this is kept apart from attempts: it is never a mark,
// and progress never reads it.

export const STATES = ["learning", "passed", "weak"] as const;
export type Practice = { state: (typeof STATES)[number]; weak_results: number };
export type Result = { slo: string; right: number; answered: number };

// Two weak results move an SLO up in the revision plan.
export const WEAK_TWICE = 2;

// The state after one more test. Under half right is weak. Four fifths right is
// good, but one lucky guess isn't enough to pass: that takes two questions, or a
// good result on an SLO that was already going well.
export function nextState(before: Practice | null, { right, answered }: { right: number; answered: number }): Practice {
  const share = right / answered;
  const weak_results = before?.weak_results ?? 0;
  if (share < 0.5) return { state: "weak", weak_results: weak_results + 1 };
  if (share < 0.8) return { state: "learning", weak_results };
  return { state: answered >= 2 || (before !== null && before.state !== "weak") ? "passed" : "learning", weak_results: 0 };
}

// Saves one test's results. The same test sent twice counts once.
export async function savePractice(c: Client, who: Self, test: string, at: { subject: string; grade: number }, results: Result[]): Promise<{ slo: string; state: Practice["state"] }[]> {
  const { rows } = await c.query<{ slo_id: number; code: string; state: Practice["state"] | null; weak_results: number | null; last_test: string | null }>(
    `SELECT o.slo_id, o.code, s.state, s.weak_results, s.last_test
       FROM slos o JOIN subtopics USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
       LEFT JOIN practice_states s ON s.slo_id = o.slo_id AND s.org_id = $1 AND s.user_id = $2
      WHERE su.slug = $3 AND t.grade = $4 AND o.code = ANY ($5::text[])`,
    [who.orgId, who.userId, at.subject, at.grade, results.map((r) => r.slo)],
  );
  const saved: { slo: string; state: Practice["state"] }[] = [];
  for (const row of rows) {
    const before = row.state ? { state: row.state, weak_results: row.weak_results! } : null;
    const next = row.last_test === test ? before! : nextState(before, results.find((r) => r.slo === row.code)!);
    await c.query(
      `INSERT INTO practice_states (org_id, user_id, slo_id, state, weak_results, last_test) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (org_id, user_id, slo_id) DO UPDATE
         SET state = excluded.state, weak_results = excluded.weak_results, last_test = excluded.last_test,
             tests_finished = practice_states.tests_finished + 1, finished_at = now()
       WHERE practice_states.last_test <> excluded.last_test`,
      [who.orgId, who.userId, row.slo_id, next.state, next.weak_results, test],
    );
    saved.push({ slo: row.code, state: next.state });
  }
  return saved;
}

export const PracticeStateSchema = z.object({
  subject: z.string(),
  grade: z.number(),
  topic: z.number(),
  slo: z.string(),
  state: z.enum(STATES).describe("learning, passed or weak, from short tests an AI wrote and nobody checked. Not a mark."),
  weak_results: z.number().describe("Weak results since the last good one."),
});
export type PracticeState = z.infer<typeof PracticeStateSchema>;

// Weak ones first. Kept to what fits a chat.
export async function practiceStates(c: Client, who: Self, filter: Filter): Promise<PracticeState[]> {
  const { rows } = await c.query<PracticeState>(
    `SELECT su.slug AS subject, t.grade, t.number AS topic, o.code AS slo, s.state, s.weak_results
       FROM practice_states s JOIN slos o USING (slo_id) JOIN subtopics USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
      WHERE s.org_id = $1 AND s.user_id = $2 AND ($3::text IS NULL OR su.slug = $3) AND ($4::int IS NULL OR t.grade = $4) AND ($5::text IS NULL OR t.number::text = $5)
      ORDER BY array_position(ARRAY['weak', 'learning', 'passed'], s.state), s.weak_results DESC, su.slug, t.grade, t.number, length(o.code), o.code
      LIMIT 300`,
    [who.orgId, who.userId, filter.subject ?? null, filter.grade ?? null, filter.topic ?? null],
  );
  return rows;
}

const ENOUGH_SLOS = 3;
const SEVERAL_TOPICS = 3;

// The topics a specimen exam could cover: at least three, each with a few SLOs tried.
export function readyForSpecimen(tried: { topic: number }[]): number[] {
  const count = new Map<number, number>();
  for (const { topic } of tried) count.set(topic, (count.get(topic) ?? 0) + 1);
  const topics = [...count].filter(([, n]) => n >= ENOUGH_SLOS).map(([topic]) => topic).sort((a, b) => a - b);
  return topics.length >= SEVERAL_TOPICS ? topics : [];
}
