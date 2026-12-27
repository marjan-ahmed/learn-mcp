// Links SLOs to passages from a file of checked quotes, instead of a search and a
// judge: content/<level>/<subject>/library/links-<grade>.json, git-ignored because it
// quotes the books. Each quote names its book and page, and must be found there.
//
// Only SLOs marked "full" are linked. One already reviewed is left alone.
import type pg from "pg";
import { z } from "zod";
import { rebuildPacket, scopeSlos, type Scope } from "./db.ts";

const slug = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export const LinksFile = z.strictObject({
  written_by: z.string(),
  links: z.array(
    z.strictObject({
      slo: z.string().min(1).max(20),
      coverage: z.enum(["full", "part", "none"]),
      quotes: z.array(z.strictObject({ source: slug, page: z.number().int().positive(), quote: z.string().min(1) })),
      flags: z.array(z.strictObject({ kind: z.enum(["book_error", "conflict"]), source: slug, other: slug.nullable(), note: z.string().min(1).max(2000) })),
    }),
  ),
});
type Link = z.infer<typeof LinksFile>["links"][number];
type Found = { passage_id: number; source_id: number; slug: string; rank: number; page_from: number; page_to: number; text: string };

// Bold, headings and line breaks differ between a passage and the quote.
const plain = (s: string) => s.replace(/[#*>\s]+/g, "");

export function passagesFor(link: Link, passages: Found[]): { hits: Map<Found, number>; missing: string[] } {
  const hits = new Map<Found, number>();
  const missing: string[] = [];
  for (const q of link.quotes) {
    const at = passages.find((p) => p.slug === q.source && p.page_from <= q.page && p.page_to >= q.page && plain(p.text).includes(plain(q.quote)));
    if (at) hits.set(at, (hits.get(at) ?? 0) + 1);
    else missing.push(`${q.source} page ${q.page}`);
  }
  return { hits, missing };
}

// Which book's row counts as full. The first-ranked book alone, when every quote
// is from it. Otherwise the books cover the SLO together: the last-ranked one that
// holds the most quotes is marked full, so the packet reads on until it has them all.
export function rowCoverage(hits: Map<Found, number>): Map<number, "full" | "partial"> {
  const books = new Map<number, { rank: number; quotes: number }>();
  for (const [p, n] of hits) books.set(p.source_id, { rank: p.rank, quotes: (books.get(p.source_id)?.quotes ?? 0) + n });
  const last = [...books].sort(([, a], [, b]) => b.rank - a.rank || b.quotes - a.quotes)[0]?.[0];
  return new Map([...books.keys()].map((id) => [id, id === last ? "full" : "partial"]));
}

export async function linkSlos(db: pg.Client, scope: Scope, links: Link[], by: string, save: boolean): Promise<string[]> {
  const slos = new Map((await scopeSlos(db, scope)).map((s) => [s.code, s.slo_id]));
  const { rows: sources } = await db.query<{ source_id: number; slug: string }>(
    "SELECT source_id, s.slug FROM sources s JOIN subjects su USING (subject_id) WHERE su.level_code = $1 AND su.slug = $2",
    [scope.level, scope.subject],
  );
  const ids = new Map(sources.map((s) => [s.slug, s.source_id]));
  const { rows: passages } = await db.query<Found>(
    "SELECT passage_id, source_id, s.slug, s.aku_rank AS rank, page_from, page_to, text FROM passages JOIN sources s USING (source_id) WHERE source_id = ANY ($1::int[]) ORDER BY source_id, ordinal",
    [[...ids.values()]],
  );
  const { rows: done } = await db.query<{ slo_id: number }>("SELECT DISTINCT slo_id FROM slo_sources WHERE status <> 'proposed'");
  const reviewed = new Set(done.map((r) => r.slo_id));

  const problems: string[] = [];
  let linked = 0;
  let left = 0;
  for (const link of links.filter((l) => l.coverage === "full")) {
    const sloId = slos.get(link.slo);
    if (!sloId) {
      problems.push(`${link.slo}: not in the loaded syllabus`);
      continue;
    }
    if (reviewed.has(sloId)) {
      left++;
      continue;
    }
    const { hits, missing } = passagesFor(link, passages);
    if (missing.length > 0) {
      problems.push(`${link.slo}: quote not found in ${missing.join(", ")}`);
      continue;
    }
    linked++;
    if (!save) continue;
    const rows = rowCoverage(hits);
    await db.query("BEGIN");
    try {
      await db.query("DELETE FROM slo_sources WHERE slo_id = $1", [sloId]);
      for (const [source, coverage] of rows) {
        const rank = passages.find((p) => p.source_id === source)!.rank;
        await db.query(
          "INSERT INTO slo_sources (slo_id, source_id, coverage, rank, note, status, decided_by, decided_at) VALUES ($1, $2, $3, $4, $5, 'approved', $6, now())",
          [sloId, source, coverage, rank, rows.size > 1 ? "The books listed cover this SLO together." : null, by],
        );
      }
      for (const [p, quotes] of hits) {
        const alone = hits.size === 1;
        await db.query(
          "INSERT INTO slo_source_passages (slo_id, source_id, passage_id, coverage, reason, score) VALUES ($1, $2, $3, $4, $5, $6)",
          [sloId, p.source_id, p.passage_id, alone ? "full" : "partial", `Holds ${quotes} of the ${link.quotes.length} lines quoted for this SLO.`, quotes / link.quotes.length],
        );
      }
      for (const f of link.flags) {
        await db.query("INSERT INTO book_flags (slo_id, kind, source_id, other_source_id, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)", [sloId, f.kind, ids.get(f.source), f.other && ids.get(f.other), f.note, by]);
      }
      await db.query("COMMIT");
    } catch (err) {
      await db.query("ROLLBACK");
      throw err;
    }
    await rebuildPacket(db, sloId);
  }
  return [`${linked} SLOs ${save ? "linked" : "can be linked"}, ${left} already reviewed and left alone, ${problems.length} with a problem.`, ...problems];
}
