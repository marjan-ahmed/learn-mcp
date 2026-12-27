import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "./mcp";
import { requireDatabase, testQuestion, withOwner } from "./neon";

// Made-up SLOs and passages: no book text is in the repo.

const body = {
  passages: [{ rank: 1, coverage: "full", citation: { book: "Made-up Book", chapter: "One", pages: "3-4" }, text: "A made-up sentence about widgets. ".repeat(300) }],
};

beforeAll(async () => {
  requireDatabase();
  await testQuestion("slo-packet");
  await testQuestion("slo-bare");
  await withOwner(async (c) => {
    await c.query(
      `INSERT INTO slo_packets (slo_id, coverage, body, tokens)
       SELECT slo_id, 'full', $1, 1 FROM slos WHERE code = 'slo-packet'
       ON CONFLICT (slo_id) DO UPDATE SET coverage = excluded.coverage, body = excluded.body`,
      [JSON.stringify(body)],
    );
    await c.query(
      `INSERT INTO slo_structures (slo_id, position, name, smiles, note) SELECT slo_id, 1, 'Ethanol', 'CCO', NULL FROM slos WHERE code = 'slo-packet'
       ON CONFLICT DO NOTHING`,
    );
    await c.query(
      `WITH s AS (INSERT INTO sources (subject_id, slug, title, publisher, kind, aku_rank)
                   SELECT subject_id, 'listed', 'Listed Book', 'Nobody', 'book', 1 FROM subjects WHERE slug = 'test-subject'
                   ON CONFLICT (subject_id, slug) DO UPDATE SET title = excluded.title RETURNING source_id)
       INSERT INTO source_grades (source_id, grade) SELECT source_id, 10 FROM s ON CONFLICT DO NOTHING`,
    );
  });
});

describe("explain_slo", () => {
  it("returns the whole approved passage with its citation", async () => {
    const result = await callTool("explain_slo", { subject: "test-subject", slo: "slo-packet", marks: 2 });
    expect(result.structuredContent).toMatchObject({ status: "full", nearest_source: null, practice_questions: [expect.stringMatching(/\(\d+\)$/)] });
    expect(result.structuredContent.answer_rule).toContain("no quiz, question or mark scheme of your own");
    expect(result.structuredContent.answer_rule).toContain("Get one with practice_question");
    expect(result.structuredContent.passages).toEqual([{ book: "Made-up Book", chapter: "One", pdf_pages: "3-4", text: body.passages[0]!.text }]);
    expect(result.content[0]!.text).toContain(body.passages[0]!.text);
    expect(result.content[0]!.text).toContain("2 distinct points");
    expect(result.structuredContent.structures).toEqual([{ name: "Ethanol", smiles: "CCO", note: null }]);
  });

  it("says not_covered when nothing is approved, and names the listed book", async () => {
    const result = await callTool("explain_slo", { subject: "test-subject", slo: "slo-bare" });
    expect(result.structuredContent).toMatchObject({
      status: "not_covered",
      passages: [],
      nearest_source: { title: "Listed Book", publisher: "Nobody", kind: "book", pdf_pages: null },
    });
    expect(result.content[0]!.text).toContain("Listed Book");
  });

  it("gives an error the model can act on for an unknown SLO", async () => {
    const result = await callTool("explain_slo", { subject: "test-subject", slo: "99.9.9" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("no SLO 99.9.9");
  });
});
