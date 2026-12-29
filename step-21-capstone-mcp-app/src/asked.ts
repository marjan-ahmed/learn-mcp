import type { Client } from "pg";

// How often the past papers asked an idea, counted from exam_idea_papers, where
// each row is one time. It says what the papers loaded so far held, never what
// the next one will. No rows gives null, and null is shown as nothing: an SLO
// Slate has no record for must not read as "never asked".

export type Asked = { times: number; years: number[] };

// One printed question can test two ideas of the same SLO. It was asked once, so
// it counts once. Years come newest first. `slo` is a column name in the caller's
// own SQL, never a value.
export const askedSql = (slo: string) => `
  (SELECT CASE WHEN count(*) > 0 THEN json_build_object(
            'times', count(DISTINCT (p.year, p.paper, p.question)),
            'years', json_agg(DISTINCT p.year ORDER BY p.year DESC)) END
     FROM exam_idea_slos x JOIN exam_idea_papers p USING (idea_id)
    WHERE x.slo_id = ${slo})`;

// "asked 4 times: 2026, 2025, 2023". Empty when there is no record.
export function askedLine(asked: Asked | null): string {
  if (!asked) return "";
  return `asked ${asked.times === 1 ? "once" : `${asked.times} times`}: ${asked.years.join(", ")}`;
}

// The papers the counts are out of. A year that isn't here was not looked at,
// which is not the same as not asked.
export async function papersCounted(c: Client, at: { subject: string; level: string | null; grade: number | null }): Promise<number[]> {
  const { rows } = await c.query<{ year: number }>(
    `SELECT DISTINCT p.year FROM exam_idea_papers p JOIN exam_ideas i USING (idea_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
      WHERE su.slug = $1 AND ($2::text IS NULL OR su.level_code = $2) AND ($3::int IS NULL OR t.grade = $3) ORDER BY p.year DESC`,
    [at.subject, at.level, at.grade],
  );
  return rows.map((r) => r.year);
}
