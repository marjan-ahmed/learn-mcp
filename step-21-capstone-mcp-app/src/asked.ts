import type { Client } from "pg";

// How often the past papers asked an idea, counted from exam_idea_papers, where
// each row is one printed question or part of one. It says what the papers loaded
// so far held, never what the next one will. No rows gives null, and null is shown
// as nothing: an SLO Slate has no record for must not read as "never asked".
//
// One wording everywhere a student can see a count (the SLO card, the explanation,
// the SLO list, the test card): in how many of the papers counted it came, which
// years, and how often in Paper I (MCQs) and Paper II (written questions and their
// parts). A Paper II part is named as a part, so "7" never reads as seven papers.

export type Asked = {
  // Printed questions or parts, once each, in all the papers counted.
  times: number;
  // The years it came, newest first.
  years: number[];
  // How many of those were in Paper I and in Paper II.
  paper1: number;
  paper2: number;
  // How many papers were counted for this subject and class.
  papers: number;
};

// One printed question can test two ideas of the same SLO. It was asked once, so
// it counts once. Years come newest first. `slo` is a column name in the caller's
// own SQL, never a value.
export const askedSql = (slo: string) => `
  (SELECT CASE WHEN count(*) > 0 THEN json_build_object(
            'times', count(DISTINCT (p.year, p.paper, p.question)),
            'years', json_agg(DISTINCT p.year ORDER BY p.year DESC),
            'paper1', count(DISTINCT (p.year, p.paper, p.question)) FILTER (WHERE p.paper = 1),
            'paper2', count(DISTINCT (p.year, p.paper, p.question)) FILTER (WHERE p.paper = 2),
            'papers', (SELECT count(DISTINCT q.year) FROM exam_idea_papers q JOIN exam_ideas qi USING (idea_id) JOIN topics qt USING (topic_id)
                        WHERE (qt.subject_id, qt.grade) = (SELECT st.subject_id, st.grade FROM slos so JOIN subtopics ss USING (subtopic_id) JOIN topics st USING (topic_id) WHERE so.slo_id = ${slo}))) END
     FROM exam_idea_slos x JOIN exam_idea_papers p USING (idea_id)
    WHERE x.slo_id = ${slo})`;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// "came in 5 of the 5 past papers counted (2026, 2025, 2024, 2023, 2019): 6 MCQs in
// Paper I, 1 written question or part in Paper II". Empty when there is no record.
export function askedLine(asked: Asked | null): string {
  if (!asked) return "";
  const where = [
    asked.paper1 ? `${plural(asked.paper1, "MCQ", "MCQs")} in Paper I` : "",
    asked.paper2 ? `${plural(asked.paper2, "written question or part", "written questions or parts")} in Paper II` : "",
  ].filter(Boolean).join(", ");
  return `came in ${asked.years.length} of the ${asked.papers} past papers counted (${asked.years.join(", ")})${where ? `: ${where}` : ""}`;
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
