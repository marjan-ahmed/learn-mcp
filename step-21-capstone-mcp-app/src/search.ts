import type { Client } from "pg";

// Search by meaning over the approved book passages. The Worker's search_books tool and
// scripts/retrieval-eval.ts run this same query, so what is measured is what
// students get.

// Below this cosine similarity a passage is not an answer. The value depends on
// the model; `npm run eval:retrieval` measures it.
export const MIN_SIMILARITY = { "@cf/baai/bge-m3": 0.5, "test-lexicon-v1": 0.2 } as const;
export const MAX_HITS = 3;

export type Hit = { book: string; chapter: string; page_from: number; page_to: number; text: string; similarity: number; slos: string[] };
export type SearchScope = { subject: string; level: string | null; grade: number | null };

export function minSimilarity(model: string): number {
  return MIN_SIMILARITY[model as keyof typeof MIN_SIMILARITY] ?? 1;
}

// The passages a person approved for an SLO of this scope, with those SLOs.
const APPROVED = `WITH approved AS (
       SELECT x.passage_id, array_agg(o.code ORDER BY length(o.code), o.code) AS slos
         FROM slo_sources m
         JOIN slo_source_passages x USING (slo_id, source_id)
         JOIN slos o USING (slo_id)
         JOIN subtopics st USING (subtopic_id)
         JOIN topics t USING (topic_id)
         JOIN subjects su USING (subject_id)
        WHERE m.status = 'approved' AND x.coverage <> 'none'
          AND su.slug = $1 AND ($2::text IS NULL OR su.level_code = $2) AND ($3::int IS NULL OR t.grade = $3)
        GROUP BY x.passage_id
     )`;

// The nearest passages, however near. The caller applies the threshold. A
// passage counts only when a person approved it for an SLO of this scope; the
// SLOs it was approved for come with it.
export async function nearestPassages(client: Client, s: SearchScope, model: string, vector: number[]): Promise<Hit[]> {
  const { rows } = await client.query<Hit>(
    `${APPROVED}
     SELECT src.title AS book, p.chapter, p.page_from, p.page_to, p.text, a.slos,
            (1 - (p.embedding <=> $5::vector))::float8 AS similarity
       FROM approved a
       JOIN passages p USING (passage_id)
       JOIN sources src USING (source_id)
      WHERE p.embedding_model = $4
      ORDER BY p.embedding <=> $5::vector, p.passage_id
      LIMIT ${MAX_HITS}`,
    [s.subject, s.level, s.grade, model, JSON.stringify(vector)],
  );
  return rows;
}

// For when the embedding model can't be reached (its free daily allowance runs
// out): the approved passages that hold most of the question's own words. It
// misses other wordings, so finding nothing here is not proof of "not covered",
// unless the scope has no approved passage at all (`empty`).
export async function passagesByWords(client: Client, s: SearchScope, question: string): Promise<{ hits: Hit[]; empty: boolean }> {
  const { rows } = await client.query<Hit>(
    `${APPROVED}, words AS (SELECT tsvector_to_array(to_tsvector('english', $4)) AS w),
     scored AS (
       SELECT a.passage_id, a.slos, (SELECT count(*) FROM unnest(w) word WHERE word = ANY (tsvector_to_array(p.keywords)))::float8 / greatest(cardinality(w), 1) AS share
         FROM approved a JOIN passages p USING (passage_id), words
     )
     SELECT src.title AS book, p.chapter, p.page_from, p.page_to, p.text, c.slos, c.share AS similarity
       FROM scored c
       JOIN passages p USING (passage_id)
       JOIN sources src USING (source_id), words
      ORDER BY c.share DESC, ts_rank_cd(p.keywords, array_to_string(ARRAY(SELECT quote_literal(x) FROM unnest(w) x), ' | ')::tsquery) DESC, p.passage_id
      LIMIT ${MAX_HITS}`,
    [s.subject, s.level, s.grade, question],
  );
  return { hits: rows.filter((r) => r.similarity >= 0.6), empty: rows.length === 0 };
}

// At most `words` words around the first word of the question found in the text.
// Search says where to look; it doesn't reprint the book.
export function snippet(text: string, question: string, words = 25): string {
  const all = text.replace(/\s+/g, " ").trim().split(" ");
  const wanted = question.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);
  const found = all.findIndex((w) => wanted.some((q) => w.toLowerCase().includes(q)));
  const start = Math.max(0, Math.min(found - 5, all.length - words));
  const part = all.slice(start, start + words).join(" ");
  return `${start > 0 ? "… " : ""}${part}${start + words < all.length ? " …" : ""}`;
}
