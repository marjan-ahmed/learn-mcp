import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteRowsOf, requireDatabase, withOwner } from "./neon";
import { EXAMPLES } from "./visuals/examples";

let A: TestUser;

beforeAll(async () => {
  requireDatabase();
  A = await createTestUser();
  useToken(A.token);
});
afterAll(() => deleteRowsOf([A]));

describe("draw_visual", () => {
  it.each(Object.entries(EXAMPLES))("accepts a sound drawing: %s", async (_name, visual) => {
    const result = await callTool("draw_visual", { subject: "chemistry", slo: null, from_book: true, ...visual });
    // Words in order are a picture only for an SLO that asks for a flowchart.
    if (visual.steps) return expect(result.content[0]!.text).toContain("only a list of steps");
    expect(result.isError, result.content[0]!.text).toBeFalsy();
    expect(result.structuredContent).toEqual({ drawn: true, title: visual.title });
  });

  it("sends the icons beside the answer, where the assistant doesn't read them", async () => {
    const result = (await callTool("draw_visual", { subject: "chemistry", slo: null, from_book: true, ...EXAMPLES.photosynthesis! })) as Awaited<ReturnType<typeof callTool>> & { _meta?: Record<string, Record<string, { src: string }>> };
    expect(Object.keys(result._meta!["slate/icons"]!).sort()).toEqual(["leaf", "sun"]);
    expect(JSON.stringify([result.content, result.structuredContent])).not.toContain("data:image");
  });

  it("gives the drawing guide with the icons that fit, once for every subject", async () => {
    const result = await callTool("drawing_guide", { subject: "chemistry", idea: "how a leaf makes food from light", things: ["sun"] });
    expect(result.isError, result.content[0]!.text).toBeFalsy();
    const { guide, icons } = result.structuredContent as { guide: string; icons: { name: string }[] };
    expect(icons.map((i) => i.name)).toEqual(expect.arrayContaining(["leaf", "sun"]));
    expect(guide).toContain("Find the one idea");
    expect(result.content[0]!.text).toContain("with draw_visual only for an idea with no such card");
  });

  it("has to be told whether the facts are from the book", async () => {
    const { from_book: _, ...silent } = EXAMPLES.pie!;
    expect((await callTool("draw_visual", { subject: "chemistry", slo: null, ...silent })).isError).toBe(true);
    expect((await callTool("draw_visual", { subject: "chemistry", slo: null, ...silent, from_book: false })).isError).toBeFalsy();
  });

  it("sends back names in boxes with icons that may fit, for an assistant that skipped the guide", async () => {
    const box = (text: string, x: number) => ({ kind: "box", x, y: 10, w: 7, h: 3, text, about: "What it is." });
    const bare = { from_book: false, title: "How a leaf uses the sun", try_this: "Tap each part.", scene: { x: [0, 34], y: [0, 23], shapes: [box("Sun", 4), box("Leaf", 22)] } };
    const result = await callTool("draw_visual", { subject: "chemistry", slo: null, ...bare });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/only names in boxes[\s\S]*Icons that may fit[\s\S]*(leaf|sun) \d/);
    expect((await callTool("draw_visual", { subject: "chemistry", slo: null, ...bare, simple: true })).isError).toBe(true);
  });

  it("sends a broken drawing back with what to correct", async () => {
    const broken = { ...EXAMPLES.momentum!, readouts: [{ label: "Speed", formula: "momentum / m1" }] };
    const result = await callTool("draw_visual", { subject: "chemistry", slo: null, from_book: true, ...broken });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("nothing is called momentum");
  });

  it("draws nothing for a subject with no book, even for a student with no profile", async () => {
    for (const [tool, args] of [["draw_visual", { slo: null, from_book: false, ...EXAMPLES.pie! }], ["drawing_guide", { idea: "how the heart pumps blood" }], ["search_books", { question: "how the heart pumps blood" }]] as const) {
      const result = await callTool(tool, { subject: "biology", ...args });
      expect(result.isError, tool).toBe(true);
      expect(result.content[0]!.text, tool).toContain("Slate doesn't have the biology book yet");
    }
  });

  it("refuses code and unknown fields", async () => {
    const bad = [{ ...EXAMPLES.pie!, html: "<script>alert(1)</script>" }, { ...EXAMPLES.pie!, values: [{ name: "n", formula: "fetch('https://example.com')" }] }];
    for (const visual of bad) expect((await callTool("draw_visual", { subject: "chemistry", slo: null, from_book: true, ...visual })).isError).toBe(true);
  });

  it("doesn't use up one of the day's calls", async () => {
    const calls = await withOwner((c) => c.query("SELECT 1 FROM usage_counters WHERE user_id = $1 AND kind = 'day'", [A.userId]));
    expect(calls.rowCount).toBe(0);
  });
});
