import type { Client } from "pg";
import type { Asked } from "./brief";
import type { Scheme } from "./mark";
import type { MarkingConfig } from "./rules";

// A written question's scheme, read whole from the question itself: its marks,
// parts, command words and mark points. Nothing about the paper's shape is
// assumed. check_answer and the marking eval both read it here.

export type Cited = { text: string; pages: { book: string; chapter: string; pages: string }[] };
export type Loaded = { asked: Asked; scheme: Scheme; config: MarkingConfig; approved: boolean; model: Cited[] };

type Row = {
  marks: number;
  stem: string;
  status: string;
  own_terms: string[];
  command_word: string;
  slo: string;
  topic: number;
  command_rule: string | null;
  marking: MarkingConfig | null;
  parts: Scheme["parts"];
  groups: Scheme["groups"];
  points: (Scheme["points"][number] & { cited: Cited["pages"] })[];
};

export async function loadScheme(c: Client, question: number): Promise<Loaded | null> {
  const { rows } = await c.query<Row>(
    `SELECT q.marks, q.stem, q.status, q.own_terms, coalesce(q.command_word, o.command_word) AS command_word, o.code AS slo, t.number AS topic,
            su.config -> 'command_words' -> coalesce(q.command_word, o.command_word) ->> 'rule' AS command_rule,
            su.config -> 'marking' AS marking,
            coalesce((SELECT json_agg(json_build_object('part', p.part, 'marks', p.marks, 'command_word', p.command_word) ORDER BY p.part)
                        FROM question_parts p WHERE p.question_id = q.question_id), '[]') AS parts,
            coalesce((SELECT json_agg(json_build_object('name', g.group_name, 'any_n', g.any_n)) FROM mark_groups g WHERE g.question_id = q.question_id), '[]') AS groups,
            coalesce((SELECT json_agg(json_build_object('id', m.mark_point_id, 'part', m.part, 'position', m.position, 'marks', m.marks, 'kind', m.kind, 'text', m.text,
                               'accept', m.accept, 'reject', m.reject, 'needs', m.needs, 'group', m.group_name, 'carries_from', m.carries_from,
                               -- Only passages approved for this SLO: the packet, and nothing else.
                               'cited', coalesce((SELECT json_agg(json_build_object('book', src.title, 'chapter', p.chapter, 'pages',
                                                          CASE WHEN p.page_from = p.page_to THEN p.page_from::text ELSE p.page_from || '-' || p.page_to END) ORDER BY ss.rank, p.ordinal)
                                                    FROM mark_point_citations mc
                                                    JOIN passages p USING (passage_id)
                                                    JOIN sources src USING (source_id)
                                                    JOIN slo_source_passages x ON x.passage_id = p.passage_id AND x.slo_id = q.slo_id AND x.coverage <> 'none'
                                                    JOIN slo_sources ss ON ss.slo_id = x.slo_id AND ss.source_id = x.source_id AND ss.status = 'approved'
                                                   WHERE mc.mark_point_id = m.mark_point_id), '[]'))
                               ORDER BY m.part NULLS FIRST, m.position)
                        FROM mark_points m WHERE m.question_id = q.question_id), '[]') AS points
       FROM questions q
       JOIN slos o USING (slo_id)
       JOIN subtopics st USING (subtopic_id)
       JOIN topics t USING (topic_id)
       JOIN subjects su USING (subject_id)
      WHERE q.question_id = $1 AND q.type <> 'mcq'`,
    [question],
  );
  const r = rows[0];
  if (!r) return null;
  const scheme: Scheme = { marks: r.marks, command_word: r.command_word, own_terms: r.own_terms, parts: r.parts, groups: r.groups, points: r.points.map(({ cited: _, ...p }) => p) };

  // Enough points for full marks, and only those a book page supports.
  const model: Cited[] = [];
  const left = new Map(r.groups.map((g) => [g.name, g.any_n]));
  const config: MarkingConfig = r.marking ?? { written_by: "nobody", rules: [], traps: [] };
  const penalty = config.rules.find((x) => x.check === "ticks");
  for (const p of r.points) {
    if (p.cited.length === 0 || p.kind === penalty?.kind) continue;
    if (p.group) {
      const room = left.get(p.group) ?? 0;
      if (room < p.marks) continue;
      left.set(p.group, room - p.marks);
    }
    model.push({ text: p.text, pages: p.cited });
  }
  return { asked: { stem: r.stem, slo: r.slo, topic: r.topic, command_rule: r.command_rule }, scheme, config, approved: r.status === "approved", model };
}
