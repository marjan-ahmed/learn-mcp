import { describe, expect, it } from "vitest";
import { rebuildPackets } from "../scripts/map-slos/db";
import { requireDatabase, testQuestion, withOwner } from "./neon";

// The database itself keeps a packet from outliving its mapping. Everything here
// is made up and rolled back.

describe("the map tables", () => {
  it("drop the packet when the mapping changes, and reopen a row whose passage goes", async () => {
    requireDatabase();
    await testQuestion("slo-map");
    await withOwner(async (c) => {
      const id = async (sql: string, values: unknown[] = []) => (await c.query<{ id: number }>(sql, values)).rows[0]!.id;
      await c.query("BEGIN");
      try {
        const slo = await id("SELECT slo_id AS id FROM slos WHERE code = 'slo-map' LIMIT 1");
        const source = await id(
          `INSERT INTO sources (subject_id, slug, title, publisher, kind, aku_rank)
           SELECT subject_id, 'made-up-book', 'B', 'P', 'book', 1 FROM subjects WHERE slug = 'test-subject' LIMIT 1 RETURNING source_id AS id`,
        );
        const passage = await id(
          `INSERT INTO passages (source_id, ordinal, chapter, section, page_from, page_to, text, tokens, embedding, embedding_model)
           VALUES ($1, 1, 'c', 's', 1, 1, 't', 1, array_fill(0.1, ARRAY[1024])::vector, 'test') RETURNING passage_id AS id`,
          [source],
        );
        const packets = async () => (await c.query("SELECT 1 FROM slo_packets WHERE slo_id = $1", [slo])).rowCount;
        const pack = () => c.query("INSERT INTO slo_packets (slo_id, coverage, body, tokens) VALUES ($1, 'full', '{}', 1)", [slo]);

        await c.query("INSERT INTO slo_sources (slo_id, source_id, coverage, rank, status, decided_by, decided_at) VALUES ($1, $2, 'full', 1, 'approved', 'x', now())", [slo, source]);
        await c.query("INSERT INTO slo_source_passages (slo_id, source_id, passage_id, coverage, reason, score) VALUES ($1, $2, $3, 'full', 'r', 1)", [slo, source, passage]);
        await pack();
        await c.query("UPDATE slo_source_passages SET coverage = 'partial' WHERE slo_id = $1", [slo]);
        expect(await packets()).toBe(0);

        // A new line for the SLO drops the packet too, and the rebuild a content load
        // ends with brings the approved pages back with the new line.
        await c.query("UPDATE subjects SET config = $1 WHERE slug = 'test-subject'", [JSON.stringify({ command_words: { define: { rule: "r" } } })]);
        await pack();
        await c.query("UPDATE slos SET text = 'A new line' WHERE slo_id = $1", [slo]);
        expect(await packets()).toBe(0);
        const again = (await rebuildPackets(c, [slo])).get(slo);
        expect(again).toMatchObject({ slo: { text: "A new line" }, coverage: "full", passages: [{ text: "t" }] });
        expect(await packets()).toBe(1);

        await c.query("DELETE FROM passages WHERE passage_id = $1", [passage]);
        expect(await packets()).toBe(0);
        const { rows } = await c.query("SELECT status, decided_by FROM slo_sources WHERE slo_id = $1", [slo]);
        expect(rows).toEqual([{ status: "proposed", decided_by: null }]);
      } finally {
        await c.query("ROLLBACK");
      }
    });
  });
});
