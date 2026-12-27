// Saves a book's passages. Only new or changed ones are embedded and written, so
// correcting a page doesn't undo the review of the rest of the book.
import type pg from "pg";
import { EMBED_MODEL } from "../../src/embed.ts";
import { embedTexts } from "./cloud.ts";
import { sharedWords, type Passage } from "./text.ts";

type Saved = { passage_id: number; chapter: string; page_from: number; page_to: number; text: string };

// How much of the shorter text must be in the other for a changed passage to
// count as the same one, corrected.
const SAME_PASSAGE = 0.5;

export async function savePassages(db: pg.Client, source: number, list: Passage[], keepApprovals: boolean): Promise<string> {
  const { rows: old } = await db.query<Saved>("SELECT passage_id, chapter, page_from, page_to, text FROM passages WHERE source_id = $1 ORDER BY ordinal", [source]);
  const spare = Map.groupBy(old, (p) => p.text);
  const kept = list.map((p) => spare.get(p.text)?.shift());
  const gone = old.filter((p) => !kept.includes(p));
  const fresh = list.flatMap((p, i) => (kept[i] ? [] : [{ ...p, ordinal: i + 1 }]));
  const vectors = await embedTexts(fresh.map((p) => `${p.chapter}\n${p.section}\n${p.text}`));

  await db.query("BEGIN");
  try {
    // A packet copies the chapter's name, so a renamed one is built again.
    const renamed = list.flatMap((p, i) => (kept[i] && kept[i].chapter !== p.chapter ? [kept[i].passage_id] : []));
    await db.query("DELETE FROM slo_packets WHERE slo_id IN (SELECT slo_id FROM slo_source_passages WHERE passage_id = ANY ($1::int[]))", [renamed]);
    // Out of the way first: a place in the book is unique.
    await db.query("UPDATE passages SET ordinal = ordinal + 100000 WHERE source_id = $1", [source]);
    for (const [i, p] of list.entries()) {
      const row = kept[i];
      if (row) await db.query("UPDATE passages SET ordinal = $1, chapter = $2, section = $3, page_from = $4, page_to = $5 WHERE passage_id = $6", [i + 1, p.chapter, p.section, p.page_from, p.page_to, row.passage_id]);
    }
    const added: Saved[] = [];
    for (const [i, p] of fresh.entries()) {
      const { rows } = await db.query<Saved>(
        `INSERT INTO passages (source_id, ordinal, chapter, section, page_from, page_to, text, tokens, embedding, embedding_model)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::vector, $10) RETURNING passage_id, chapter, page_from, page_to, text`,
        [source, p.ordinal, p.chapter, p.section, p.page_from, p.page_to, p.text, p.tokens, JSON.stringify(vectors[i]), EMBED_MODEL],
      );
      added.push(rows[0]!);
    }
    const { rows: approved } = await db.query<{ slo_id: number; status: string; decided_by: string; decided_at: Date }>(
      `SELECT DISTINCT m.slo_id, m.status, m.decided_by, m.decided_at FROM slo_sources m JOIN slo_source_passages p USING (slo_id, source_id)
        WHERE m.source_id = $1 AND m.status <> 'proposed' AND p.passage_id = ANY ($2::int[])`,
      [source, gone.map((p) => p.passage_id)],
    );
    let moved = 0;
    const lost = new Set<number>();
    for (const before of keepApprovals ? gone : []) {
      const after = added.filter((p) => p.page_from <= before.page_to && p.page_to >= before.page_from && sharedWords(before.text, p.text) >= SAME_PASSAGE);
      if (after.length === 0) {
        const { rows } = await db.query<{ slo_id: number }>("SELECT slo_id FROM slo_source_passages WHERE passage_id = $1 AND coverage <> 'none'", [before.passage_id]);
        for (const r of rows) lost.add(r.slo_id);
      }
      for (const p of after) {
        const done = await db.query(
          `INSERT INTO slo_source_passages (slo_id, source_id, passage_id, coverage, reason, score)
           SELECT slo_id, source_id, $2, coverage, reason, score FROM slo_source_passages WHERE passage_id = $1 ON CONFLICT DO NOTHING`,
          [before.passage_id, p.passage_id],
        );
        moved += done.rowCount ?? 0;
        // Mark points cite passages too, and would lose the citation with it.
        await db.query("INSERT INTO mark_point_citations (mark_point_id, passage_id) SELECT mark_point_id, $2 FROM mark_point_citations WHERE passage_id = $1 ON CONFLICT DO NOTHING", [before.passage_id, p.passage_id]);
      }
    }
    await db.query("DELETE FROM passages WHERE passage_id = ANY ($1::int[])", [gone.map((p) => p.passage_id)]);
    // Deleting one reopened its approvals. Give back those that lost nothing.
    const back = keepApprovals ? approved.filter((a) => !lost.has(a.slo_id)) : [];
    if (back.length > 0) {
      for (const a of back) {
        await db.query("UPDATE slo_sources SET status = $1, decided_by = $2, decided_at = $3 WHERE slo_id = $4 AND source_id = $5", [a.status, a.decided_by, a.decided_at, a.slo_id, source]);
      }
    }
    await db.query("COMMIT");
    return `${list.length - fresh.length} passages unchanged, ${fresh.length} new, ${gone.length} removed. ${back.length} reviewed SLO rows kept (${moved} links moved), ${approved.length - back.length} sent back to proposed.`;
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  }
}
