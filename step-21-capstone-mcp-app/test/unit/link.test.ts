import { describe, expect, it } from "vitest";
import { sharedWords } from "../../scripts/ingest/text";
import { passagesFor, rowCoverage } from "../../scripts/map-slos/link";

const passage = (id: number, source: number, slug: string, rank: number, from: number, to: number, text: string) => ({ passage_id: id, source_id: source, slug, rank, page_from: from, page_to: to, text });
const a = passage(1, 1, "book-a", 1, 3, 4, "Intro.\n\nA widget is a **small part**.");
const b = passage(2, 2, "book-b", 2, 9, 9, "Widgets turn.");
const link = (quotes: { source: string; page: number; quote: string }[]) => ({ slo: "9.9.9", coverage: "full" as const, quotes, flags: [] });

describe("linking an SLO by its quotes", () => {
  it("finds a quote in its own book and page, whatever the bold and line breaks", () => {
    const { hits, missing } = passagesFor(link([{ source: "book-a", page: 4, quote: "A widget is a small part." }]), [a, b]);
    expect([...hits]).toEqual([[a, 1]]);
    expect(missing).toEqual([]);
  });

  it("reports a quote on another page, in another book or with other words", () => {
    const quotes = [
      { source: "book-a", page: 5, quote: "A widget is a small part." },
      { source: "book-b", page: 9, quote: "A widget is a small part." },
      { source: "book-a", page: 3, quote: "A widget is a large part." },
    ];
    expect(passagesFor(link(quotes), [a, b]).missing).toHaveLength(3);
  });

  it("marks the first-ranked book full alone, and otherwise the last one needed", () => {
    expect([...rowCoverage(new Map([[a, 2]]))]).toEqual([[1, "full"]]);
    expect([...rowCoverage(new Map([[a, 2], [b, 1]]))]).toEqual([[1, "partial"], [2, "full"]]);
  });
});

describe("sharedWords", () => {
  it("is high for a corrected passage and zero for another one", () => {
    const text = "acids turn blue litmus red and bases turn red litmus blue in water";
    expect(sharedWords(text, text.replace("water", "Water. New line"))).toBeGreaterThan(0.8);
    expect(sharedWords(text, "alkanes burn in air to give carbon dioxide")).toBe(0);
  });
});
