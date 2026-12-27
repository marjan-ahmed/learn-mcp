import { describe, expect, it } from "vitest";
import { cleanPage, repeatedEdges, splitIntoPassages } from "../../scripts/ingest/text";

const para = (n: number, word = "atom") => Array.from({ length: n }, () => word).join(" ");

describe("cleanPage", () => {
  it("removes the watermark, the header and the page number, and keeps numbers inside the text", () => {
    const page = "My Header\n\n## Alkanes\n\nText.\n\n12\n\nMore text.\n\nSCANNED COPY\n\n47";
    const out = cleanPage(page, { watermarks: ["scanned copy"], running_headers: ["My Header"] });
    expect(out).toBe("## Alkanes\n\nText.\n\n12\n\nMore text.\n");
  });

  it("finds lines that repeat at the edge of many pages", () => {
    const pages = Array.from({ length: 8 }, (_, i) => `Chemistry Ten\n\nbody ${i}\n\nend ${i}`);
    expect(repeatedEdges(pages)).toEqual(["Chemistry Ten"]);
  });
});

describe("splitIntoPassages", () => {
  it("follows the headings, keeps 200 to 500 words and records the pages", () => {
    const out = splitIntoPassages([
      { page: 1, text: `# Unit 1\n\n## First\n\n${para(300)}\n\n${para(150)}` },
      { page: 2, text: `${para(250)}\n\n## Second\n\n${para(220)}` },
    ]);
    expect(out.map((p) => [p.chapter, p.section, p.page_from, p.page_to])).toEqual([
      ["Unit 1", "First", 1, 1],
      ["Unit 1", "First", 2, 2],
      ["Unit 1", "Second", 2, 2],
    ]);
    for (const p of out) expect(p.text.split(/\s+/).length).toBeLessThanOrEqual(500);
  });

  it("keeps a worked example with its section", () => {
    const out = splitIntoPassages([{ page: 1, text: `## Naming\n\n${para(450)}\n\n### Example 1\n\n${para(100, "name")}` }]);
    expect(out).toHaveLength(1);
    expect(out[0]!.text).toContain("Example 1");
  });

  it("joins a short section to its neighbour, but never across chapters", () => {
    const out = splitIntoPassages([{ page: 1, text: `# A\n\n## One\n\n${para(50)}\n\n## Two\n\n${para(60)}\n\n# B\n\n${para(40)}` }]);
    expect(out.map((p) => p.chapter)).toEqual(["A", "B"]);
  });
});
