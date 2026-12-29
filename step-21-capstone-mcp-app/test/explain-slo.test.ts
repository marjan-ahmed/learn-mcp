import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { DRAWINGS_A_DAY } from "../src/tools/draw-slo";
import { createTestUser, signAccessToken } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteRowsOf, givePass, requireDatabase, testQuestion, withOwner } from "./neon";
import { EXAMPLES } from "./visuals/examples";

// Made-up SLOs and passages: no book text is in the repo.

const body = {
  passages: [{ rank: 1, coverage: "full", citation: { book: "Made-up Book", chapter: "One", pages: "3-4" }, text: "A made-up sentence about widgets. ".repeat(300) }],
};

beforeAll(async () => {
  requireDatabase();
  await testQuestion("slo-packet");
  await testQuestion("slo-bare");
  await withOwner(async (c) => {
    // Only an SLO that asks for understanding has a place for a drawing. It comes
    // first, because changing an SLO deletes its packet.
    await c.query("UPDATE slos SET level = 'understand' WHERE code = 'slo-packet'");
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
    // An SLO that asks for understanding brings the drawing guide, with pages or without.
    const understands = (result.structuredContent as { slo: { level: string } }).slo.level !== "remember";
    expect(result.content.some((c) => c.text!.includes("Find the one idea"))).toBe(understands);
  });

  it("gives an error the model can act on for an unknown SLO", async () => {
    const result = await callTool("explain_slo", { subject: "test-subject", slo: "99.9.9" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("no SLO 99.9.9");
  });

  it("draws an SLO for its card, from its own passages, and only up to the day's limit", async () => {
    const student = await createTestUser();
    await givePass(student);
    useToken(await signAccessToken({ sub: student.userId, [ORG_CLAIM]: student.orgId, scope: "mcp:read mcp:write" }));
    const vars = env as unknown as { AI: unknown };
    const before = vars.AI;
    const facts = { kind: "compare", title: "Is it a widget?", first: "Size", second: "A widget", less: "Too small", equal: "A widget", more: "Too big", quote: "A made-up sentence about widgets" };
    let asked = "";
    vars.AI = { run: async (_: string, input: unknown) => ((asked = JSON.stringify(input)), { choices: [{ message: { content: JSON.stringify(facts) } }] }) };
    try {
      const opened_at = new Date().toISOString();
      const draw = (more = {}) => callTool("draw_slo", { subject: "test-subject", slo: "slo-packet", opened_at, ...more });
      // A card in an old chat asks nothing of the model.
      expect((await draw({ opened_at: "2026-01-01T00:00:00Z" })).isError).toBe(true);
      expect(asked).toBe("");
      expect((await draw()).structuredContent).toMatchObject({ drawn: true, visual: { title: "Is it a widget?" } });
      expect(asked).toContain("made-up sentence about widgets");
      expect(asked).not.toContain(student.userId);
      await withOwner((c) => c.query("UPDATE usage_counters SET calls = $3 WHERE org_id = $1 AND user_id = $2 AND kind = 'draw'", [student.orgId, student.userId, DRAWINGS_A_DAY]));
      expect((await draw()).isError).toBe(true);
      // A card with no drawing still works, so a model out of reach is a plain error.
      vars.AI = { run: () => Promise.reject(new Error("daily allowance used up")) };
      await withOwner((c) => c.query("DELETE FROM usage_counters WHERE org_id = $1 AND user_id = $2 AND kind = 'draw'", [student.orgId, student.userId]));
      expect(JSON.stringify(await draw())).toContain("couldn't be made");
      expect((await callTool("draw_slo", { subject: "test-subject", slo: "slo-bare", opened_at })).isError).toBe(true);
    } finally {
      vars.AI = before;
      await deleteRowsOf([student]);
    }
  });

  it("puts the assistant's drawing on the SLO card, for that student only, and keeps it for an old chat", async () => {
    await testQuestion("slo-drawn");
    await withOwner((c) => c.query("UPDATE slos SET level = 'understand' WHERE code = 'slo-drawn'"));
    const [ann, ben] = [await createTestUser(), await createTestUser()];
    await givePass(ann);
    await givePass(ben);
    const at = { subject: "test-subject", slo: "slo-drawn" };
    const { from_book: _, ...pie } = EXAMPLES.pie!;
    try {
      useToken(ann.token);
      const opened = await callTool("explain_slo", at);
      const { opened_at } = opened.structuredContent as { opened_at: string };
      // No approved pages, and still told to draw, with the guide.
      expect(opened.content[0]!.text).toMatch(/call draw_for_slo with .* from_book false/);
      const look = (since = opened_at) => callTool("slo_drawing", { ...at, opened_at: since });
      expect((await look()).structuredContent).toEqual({ phase: "wait", visual: null });
      expect((await callTool("draw_for_slo", { ...at, from_book: false, ...pie })).structuredContent).toEqual({ drawn: true, title: pie.title });
      // One drawing for an answer: no second card for it, with the SLO named or not.
      const second = (slo: string | null) => callTool("draw_visual", { subject: "test-subject", slo, from_book: false, ...pie });
      expect((await second("slo-drawn")).content[0]!.text).toContain("goes on its own card");
      expect((await second(null)).content[0]!.text).toContain("already has a drawing on its SLO card");
      const { visual } = (await look()).structuredContent as { visual: Record<string, unknown> };
      expect(visual).toEqual({ ...pie, from_book: false });
      // A later card waits for its own.
      expect((await look(new Date(Date.now() + 60_000).toISOString())).structuredContent.visual).toBeNull();

      useToken(ben.token);
      expect((await look()).structuredContent.visual).toBeNull();

      // Opened again an hour later: the same picture, and nothing to draw.
      useToken(ann.token);
      await withOwner((c) => c.query("UPDATE slo_drawings SET drawn_at = drawn_at - interval '1 hour' WHERE user_id = $1", [ann.userId]));
      const hourAgo = new Date(Date.parse(opened_at) - 3_600_000).toISOString();
      expect((await look(hourAgo)).structuredContent).toMatchObject({ phase: "old", visual: { title: pie.title } });

      // Slate's own came first, so the picture isn't changed under the student.
      await withOwner((c) => c.query("UPDATE slo_drawings SET made_by = 'slate', drawn_at = now() WHERE user_id = $1", [ann.userId]));
      const late = await callTool("draw_for_slo", { ...at, from_book: false, ...pie });
      expect(late.structuredContent).toMatchObject({ drawn: false });
      expect(late.content[0]!.text).toContain("already shows a small drawing");
    } finally {
      await deleteRowsOf([ann, ben]);
    }
    // Fourteen calls to the database branch, so it needs longer than the usual two minutes.
  }, 300_000);
});
