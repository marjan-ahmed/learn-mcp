import type { Client } from "pg";
import { askedSql, type Asked } from "./asked";

// Reads of the shared content tables that several tools need. No row here
// belongs to a student.

export type SloRow = {
  slo_id: number;
  level_code: string;
  grade: number;
  topic: number;
  topic_title: string;
  code: string;
  text: string;
  // The depth the syllabus asks for, which the short text leaves out.
  depth_note: string | null;
  // AKU-EB's own words, once its written permission is recorded. Null until then.
  official_text: string | null;
  command_word: string;
  level: string;
  examined: boolean;
  coverage: "full" | "partial" | "not_covered";
  questions: number;
  asked: Asked | null;
};

export type SloScope = { subject: string; level: string | null; grade: number | null; topic: string | null };

export async function slosOf(client: Client, s: SloScope): Promise<SloRow[]> {
  const { rows } = await client.query<SloRow>(
    `SELECT o.slo_id, su.level_code, t.grade, t.number AS topic, t.title AS topic_title, o.code, o.text, o.depth_note, o.official_text, o.command_word,
            o.level, o.examined, coalesce(k.coverage, 'not_covered') AS coverage,
            (SELECT count(*)::int FROM questions q WHERE q.slo_id = o.slo_id AND q.status <> 'rejected' AND q.origin = 'slate') AS questions,
            ${askedSql("o.slo_id")} AS asked
       FROM slos o
       JOIN subtopics st USING (subtopic_id)
       JOIN topics t USING (topic_id)
       JOIN subjects su USING (subject_id)
       LEFT JOIN slo_packets k ON k.slo_id = o.slo_id
      WHERE su.slug = $1 AND ($2::text IS NULL OR su.level_code = $2) AND ($3::int IS NULL OR t.grade = $3)
        AND ($4::text IS NULL OR t.number::text = $4)
      ORDER BY su.level_code, t.grade, t.number, st.number, length(o.code), o.code`,
    [s.subject, s.level, s.grade, s.topic],
  );
  return rows;
}

// Which of these SLOs an idea's words fit, best first. English word forms count as
// one ("cracked", "cracking"). An SLO needs at least half the words, in its own
// text, its depth note, its subtopic or its topic; its own text counts most.
export async function slosAbout(client: Client, ids: number[], idea: string): Promise<number[]> {
  const { rows } = await client.query<{ slo_id: number }>(
    `WITH words AS (SELECT tsvector_to_array(to_tsvector('english', $2)) AS w),
     texts AS (
       SELECT o.slo_id, array_position($1::int[], o.slo_id) AS place,
              tsvector_to_array(to_tsvector('english', concat_ws(' ', o.text, o.official_text))) AS own,
              tsvector_to_array(to_tsvector('english', concat_ws(' ', o.text, o.official_text, o.depth_note, st.title, t.title))) AS around
         FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id)
        WHERE o.slo_id = ANY ($1::int[])
     ),
     scored AS (
       SELECT slo_id, place, cardinality(w) AS asked,
              (SELECT count(*) FROM unnest(w) x WHERE x = ANY (around)) AS near,
              (SELECT count(*) FROM unnest(w) x WHERE x = ANY (own)) AS exact
         FROM texts, words
     )
     SELECT slo_id FROM scored WHERE near > 0 AND near * 2 >= asked ORDER BY near DESC, exact DESC, place`,
    [ids, idea],
  );
  return rows.map((r) => r.slo_id);
}

export async function subjectList(client: Client): Promise<{ subject: string; level: string; name: string }[]> {
  const { rows } = await client.query<{ subject: string; level: string; name: string }>(
    "SELECT slug AS subject, level_code AS level, name FROM subjects ORDER BY level_code, slug",
  );
  return rows;
}

export type Question = {
  question_id: number;
  type: "mcq" | "crq" | "erq";
  marks: number;
  approved: boolean;
  stem: string;
  slo: string;
  command_word: string;
  options: { label: string; text: string }[];
  parts: { part: string; marks: number; command_word: string; text: string }[];
};

// A question as a student may see it: no key, no reasons, no mark points.
export const QUESTION_COLUMNS = `
  q.question_id, q.type, q.marks, q.status = 'approved' AS approved, q.stem, o.code AS slo, o.command_word,
  coalesce((SELECT json_agg(json_build_object('label', p.label, 'text', p.text) ORDER BY p.label)
              FROM question_options p WHERE p.question_id = q.question_id), '[]') AS options,
  coalesce((SELECT json_agg(json_build_object('part', r.part, 'marks', r.marks, 'command_word', r.command_word, 'text', r.text) ORDER BY r.part)
              FROM question_parts r WHERE r.question_id = q.question_id), '[]') AS parts`;

export function questionLines(q: Question): string {
  return [
    `Question ${q.question_id} (${q.type.toUpperCase()}, ${q.marks} mark${q.marks === 1 ? "" : "s"}, SLO ${q.slo}${q.approved ? "" : ", not yet checked by a teacher"}): ${q.stem}`,
    ...q.options.map((o) => `  ${o.label}. ${o.text}`),
    ...q.parts.map((p) => `  (${p.part}) ${p.text} [${p.marks}]`),
  ].join("\n");
}
