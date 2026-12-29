// The map build's reading and writing, all as the database owner.
import type pg from "pg";
import { buildPacket, type Packet, type Ranked } from "./rules.ts";

export type Scope = { level: string; subject: string; grade: number };

export type Slo = { slo_id: number; code: string; text: string; command_word: string; level: string; depth_note: string | null; examined: boolean };

export async function scopeSlos(db: pg.Client, s: Scope): Promise<Slo[]> {
  const { rows } = await db.query<Slo>(
    `SELECT o.slo_id, o.code, o.text, o.command_word, o.level, o.depth_note, o.examined
       FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
      WHERE su.level_code = $1 AND su.slug = $2 AND t.grade = $3
      ORDER BY t.number, st.number, length(o.code), o.code`,
    [s.level, s.subject, s.grade],
  );
  return rows;
}

export type Candidate = { passage_id: number; source_id: number; rank: number; chapter: string; section: string; text: string; score: number };

// The 20 best passages of this subject and grade, by meaning and by keywords
// together (reciprocal rank fusion of the two lists).
export async function searchPassages(db: pg.Client, s: Scope, query: string, vector: number[]): Promise<Candidate[]> {
  const { rows } = await db.query<Candidate>(
    `WITH pool AS (
       SELECT p.passage_id, p.source_id, src.aku_rank AS rank, p.chapter, p.section, p.text, p.embedding, p.keywords
         FROM passages p
         JOIN sources src USING (source_id)
         JOIN source_grades g ON g.source_id = src.source_id AND g.grade = $3
         JOIN subjects su ON su.subject_id = src.subject_id AND su.level_code = $1 AND su.slug = $2
     ),
     words AS (SELECT replace(plainto_tsquery('english', $4)::text, '&', '|')::tsquery AS q),
     by_meaning AS (
       SELECT passage_id, row_number() OVER (ORDER BY embedding <=> $5::vector, passage_id) AS place FROM pool ORDER BY place LIMIT 50
     ),
     by_keyword AS (
       SELECT passage_id, row_number() OVER (ORDER BY ts_rank_cd(keywords, q) DESC, passage_id) AS place
         FROM pool, words WHERE keywords @@ q ORDER BY place LIMIT 50
     ),
     both_lists AS (SELECT passage_id, place FROM by_meaning UNION ALL SELECT passage_id, place FROM by_keyword)
     SELECT pool.passage_id, pool.source_id, pool.rank, pool.chapter, pool.section, pool.text, sum(1.0 / (60 + place))::real AS score
       FROM both_lists JOIN pool USING (passage_id)
      GROUP BY pool.passage_id, pool.source_id, pool.rank, pool.chapter, pool.section, pool.text
      ORDER BY score DESC, pool.passage_id
      LIMIT 20`,
    [s.level, s.subject, s.grade, query, JSON.stringify(vector)],
  );
  return rows;
}

// Rebuilds the packets of these SLOs from their approved rows. An SLO with none
// has no packet. Two reads and two writes, however many SLOs there are.
export async function rebuildPackets(db: pg.Client, sloIds: number[]): Promise<Map<number, Packet>> {
  const { rows: heads } = await db.query<Slo & { rule: string | null }>(
    `SELECT o.slo_id, o.code, o.text, o.command_word, o.level, o.depth_note, o.examined,
            su.config -> 'command_words' -> o.command_word ->> 'rule' AS rule
       FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
      WHERE o.slo_id = ANY ($1::int[]) AND EXISTS (SELECT 1 FROM slo_sources m WHERE m.slo_id = o.slo_id AND m.status = 'approved')`,
    [sloIds],
  );
  const { rows } = await db.query<Ranked & { slo_id: number }>(
    `SELECT m.slo_id, m.rank, p.coverage, m.coverage AS "rowCoverage", p.score, src.title AS book,
            x.chapter, x.page_from AS "pageFrom", x.page_to AS "pageTo", x.text
       FROM slo_sources m
       JOIN slo_source_passages p USING (slo_id, source_id)
       JOIN passages x ON x.passage_id = p.passage_id
       JOIN sources src ON src.source_id = m.source_id
      WHERE m.slo_id = ANY ($1::int[]) AND m.status = 'approved'`,
    [sloIds],
  );
  const bySlo = Map.groupBy(rows, (r) => r.slo_id);
  const built = heads.map((slo) => {
    if (!slo.rule) throw new Error(`subject.json has no command-word rule for "${slo.command_word}" (SLO ${slo.code}). Add it and load the syllabus again.`);
    const { packet, tokens } = buildPacket(
      { slo: { code: slo.code, text: slo.text, level: slo.level }, command_word: { word: slo.command_word, rule: slo.rule }, depth_note: slo.depth_note },
      bySlo.get(slo.slo_id) ?? [],
    );
    return { slo_id: slo.slo_id, coverage: packet.coverage, body: packet, tokens };
  });
  await db.query("DELETE FROM slo_packets WHERE slo_id = ANY ($1::int[]) AND NOT slo_id = ANY ($2::int[])", [sloIds, built.map((k) => k.slo_id)]);
  await db.query(
    `INSERT INTO slo_packets (slo_id, coverage, body, tokens)
     SELECT slo_id, coverage, body, tokens FROM jsonb_to_recordset($1::jsonb) AS k(slo_id int, coverage text, body jsonb, tokens int)
     ON CONFLICT (slo_id) DO UPDATE SET coverage = excluded.coverage, body = excluded.body, tokens = excluded.tokens, built_at = now()`,
    [JSON.stringify(built)],
  );
  return new Map(built.map((k) => [k.slo_id, k.body]));
}

export async function rebuildPacket(db: pg.Client, sloId: number): Promise<Packet | null> {
  return (await rebuildPackets(db, [sloId])).get(sloId) ?? null;
}

// SLOs with no full coverage at any rank, counting only approved rows.
export async function gaps(db: pg.Client, s: Scope): Promise<{ code: string; examined: boolean; now: string; waiting: string }[]> {
  const ids = (await scopeSlos(db, s)).map((o) => o.slo_id);
  const { rows } = await db.query<{ code: string; examined: boolean; now: string; waiting: string }>(
    `SELECT o.code, o.examined,
            CASE WHEN bool_or(m.status = 'approved' AND m.coverage = 'partial') THEN 'partial only' ELSE 'nothing approved' END AS now,
            CASE WHEN bool_or(m.status = 'proposed' AND m.coverage = 'full') THEN 'a full row awaits review' ELSE '' END AS waiting
       FROM slos o LEFT JOIN slo_sources m USING (slo_id)
      WHERE o.slo_id = ANY ($1::int[])
      GROUP BY o.slo_id, o.code, o.examined
     HAVING coalesce(bool_or(m.status = 'approved' AND m.coverage = 'full'), false) = false
      ORDER BY length(o.code), o.code`,
    [ids],
  );
  return rows;
}
