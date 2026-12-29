import { afterAll, beforeAll, describe, expect, it } from "vitest";
import packetPages from "../evals/packet-pages.json";
import { testEmbed, TEST_EMBED_MODEL } from "../src/embed";
import { snippet } from "../src/search";
import { callTool, rpc } from "./mcp";
import { requireDatabase, testQuestion, withOwner } from "./neon";

// SECURITY.md, risk 4: the books are other people's work. A student gets the
// approved passages for the one SLO they ask about, each with its page, and
// there is no way to ask for a page, a chapter or a book.

const APPROVED = "Approved words about gadgets.";
const NEIGHBOUR = "Unapproved words from the rest of the same page.";
const removeSource = () => withOwner((c) => c.query("DELETE FROM sources WHERE slug = 'book-text-test'"));

beforeAll(async () => {
  requireDatabase();
  await testQuestion("slo-page");
  await removeSource();
  await withOwner(async (c) => {
    const { rows } = await c.query(
      `INSERT INTO sources (subject_id, slug, title, publisher, kind, aku_rank)
       SELECT subject_id, 'book-text-test', 'Page Book', 'Nobody', 'book', 1 FROM subjects WHERE slug = 'test-subject' RETURNING source_id`,
    );
    for (const [ordinal, text] of [[1, APPROVED], [2, NEIGHBOUR]] as const) {
      await c.query("INSERT INTO passages (source_id, ordinal, chapter, section, page_from, page_to, text, tokens, embedding, embedding_model) VALUES ($1, $2, 'One', 'Gadgets', 7, 7, $3, 5, $4, $5)", [rows[0].source_id, ordinal, text, JSON.stringify(testEmbed([text])[0]), TEST_EMBED_MODEL]);
    }
    const body = { passages: [{ rank: 1, coverage: "full", citation: { book: "Page Book", chapter: "One", pages: "7" }, text: APPROVED }] };
    await c.query(
      `INSERT INTO slo_packets (slo_id, coverage, body, tokens) SELECT slo_id, 'full', $1, 1 FROM slos WHERE code = 'slo-page'
       ON CONFLICT (slo_id) DO UPDATE SET body = excluded.body`,
      [JSON.stringify(body)],
    );
  });
});
afterAll(removeSource);

describe("book text", () => {
  it("comes only as the approved passages of one SLO, never the rest of the page", async () => {
    const result = await callTool("explain_slo", { subject: "test-subject", slo: "slo-page" });
    expect(result.structuredContent.passages).toEqual([{ book: "Page Book", chapter: "One", pdf_pages: "7", text: APPROVED }]);
    expect(JSON.stringify(result)).not.toContain("Unapproved words");
  });

  it("can't be asked for by page, chapter, book or list of SLOs", async () => {
    const { tools } = (await rpc("tools/list", {})).result;
    // from_book only labels a drawing as from the book or not. As a yes or no it can't ask for text.
    const label = ([name, schema]: [string, { type?: string }]) => name === "from_book" && schema.type === "boolean";
    const inputs = (tools as { inputSchema?: { properties?: Record<string, { type?: string }> } }[]).flatMap((t) => Object.entries(t.inputSchema?.properties ?? {}).filter((p) => !label(p)).map(([name]) => name));
    expect(inputs.length).toBeGreaterThan(5);
    expect(inputs.filter((k) => /page|chapter|book|source|passage|offset|limit/i.test(k))).toEqual([]);
    for (const args of [{ slo: ["11.1.1", "11.1.2"] }, { slo: "11.*" }, { slo: "11.1.1", page: 7 }]) {
      const reply = await callTool("explain_slo", { subject: "chemistry", ...args }).catch(() => ({ isError: true }));
      expect(reply.isError, JSON.stringify(args)).toBe(true);
    }
  });

  it("is a few words at most in a search result", () => {
    const page = Array.from({ length: 480 }, (_, i) => `word${i}`).join(" ");
    expect(snippet(page, "where is word200").replace(/…/g, "").trim().split(/\s+/)).toHaveLength(25);
  });

  it("is in no resource, only page numbers and the syllabus", async () => {
    const { result } = await rpc("resources/list", {});
    const uris = result.resources.map((r: { uri: string }) => r.uri) as string[];
    expect(uris.filter((u) => !/^(ui|skill|slate):\/\//.test(u))).toEqual([]);
    expect(uris.filter((u) => /page|passage|book|pdf/i.test(u))).toEqual([]);
  });

  it("is not in this repo: the eval files hold page numbers only", () => {
    const strings: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === "string") strings.push(v);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(packetPages);
    expect(strings.filter((s) => s.split(/\s+/).length > 40)).toEqual([]);
  });
});
