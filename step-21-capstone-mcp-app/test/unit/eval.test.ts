import { describe, expect, it } from "vitest";
import pages from "../../evals/packet-pages.json";
import set from "../../evals/retrieval.json";
import { markingGap, pageRange, problems, setProblems, type Cited, type Point } from "../../scripts/eval-rules";

const packet: Cited[] = [{ book: "Book", from: 48, to: 50 }, { book: "Other", from: 7, to: 7 }];
const point = (book: string | null, at: string | null): Point => ({ text: "x", book, pages: at });

describe("the citation eval", () => {
  it("passes an answer whose every point cites the packet", () => {
    expect(problems([point("Book", "49-50"), point("Other", "p. 7")], packet, [packet[0]!])).toEqual([]);
  });

  it("fails an answer with a point that has no citation, or no points", () => {
    expect(problems([point("Book", "49"), point(null, null)], packet, [packet[0]!])).toEqual(["point 2 has no citation"]);
    expect(problems([], packet, [packet[0]!])).toHaveLength(1);
  });

  it("fails a page outside the packet, and the right page of the wrong book", () => {
    expect(problems([point("Book", "49"), point("Book", "50-51")], packet, [packet[0]!])[0]).toContain("not in the packet");
    expect(problems([point("Book", "49"), point("Other", "49")], packet, [packet[0]!])[0]).toContain("not in the packet");
  });

  it("fails an answer that cites only pages that don't answer the question", () => {
    expect(problems([point("Other", "7")], packet, [packet[0]!])).toEqual([expect.stringContaining("no point cites a page that answers the question")]);
  });

  it("reads a page or a range", () => {
    expect([pageRange("12"), pageRange("12–13"), pageRange("none")]).toEqual([{ from: 12, to: 12 }, { from: 12, to: 13 }, null]);
  });

  it("has two questions for every SLO, expecting only pages in its packet", () => {
    expect(setProblems(set, pages)).toEqual([]);
    expect(set.questions).toHaveLength(34);
  });
});

describe("the marking eval", () => {
  const gaps = (...slate: number[]) => markingGap(slate.map((s) => ({ person: 2, slate: s })));
  it("passes at an average gap of half a mark and fails above it", () => {
    expect(gaps(2, 1)).toEqual({ average: 0.5, passed: true });
    expect(gaps(1, 1, 2).passed).toBe(false);
    // Too high and too low don't cancel out.
    expect(gaps(3, 1).average).toBe(1);
    expect(markingGap([]).passed).toBe(false);
  });
});
