import { describe, expect, it } from "vitest";
import { buildPacket, combine, ranksToUse, type Coverage, type Ranked } from "../../scripts/map-slos/rules";

const head = { slo: { code: "9.9.9", text: "Made up.", level: "remember" }, command_word: { word: "define", rule: "say it" }, depth_note: null };
const row = (rank: number, coverage: Coverage, chars = 400, over: Partial<Ranked> = {}): Ranked => ({
  rank, coverage, rowCoverage: coverage, score: 1, book: `book ${rank}`, chapter: "c", pageFrom: 3, pageTo: 4,
  text: "A sentence. ".repeat(Math.ceil(chars / 12)).slice(0, chars), ...over,
});

describe("combine", () => {
  it("is full only when one passage is full", () => {
    const j = (c: Coverage) => ({ passageId: 1, coverage: c, reason: "r", score: 1 });
    expect(combine([j("partial"), j("partial")])).toBe("partial");
    expect(combine([j("none"), j("full")])).toBe("full");
    expect(combine([j("none")])).toBe("none");
  });
});

describe("the packet", () => {
  it("uses rank 1 alone when it is full", () => {
    const { packet } = buildPacket(head, [row(1, "full"), row(2, "full")]);
    expect(packet.coverage).toBe("full");
    expect(packet.passages.map((p) => p.rank)).toEqual([1]);
    expect(packet.passages[0]!.citation).toEqual({ book: "book 1", chapter: "c", pages: "3-4" });
  });

  it("adds rank 2 only when rank 1 is partial, and rank 3 only when still not full", () => {
    expect(ranksToUse([row(1, "partial"), row(2, "full"), row(3, "full")])).toEqual([1, 2]);
    expect(ranksToUse([row(1, "partial"), row(2, "partial"), row(3, "full")])).toEqual([1, 2, 3]);
    expect(ranksToUse([row(1, "none"), row(2, "full")])).toEqual([2]);
    expect(buildPacket(head, [row(1, "partial"), row(2, "partial")]).packet.coverage).toBe("partial");
  });

  it("says not_covered when no approved passage teaches it", () => {
    expect(buildPacket(head, [row(1, "none")]).packet).toMatchObject({ coverage: "not_covered", passages: [] });
  });

  it("keeps every passage that teaches the SLO, whole", () => {
    const { packet, tokens } = buildPacket(head, [row(1, "partial", 8000), row(1, "partial", 2000), row(2, "partial", 2000)]);
    expect(packet.passages.map((p) => [p.rank, p.text.length])).toEqual([[1, 8000], [1, 2000], [2, 2000]]);
    expect(tokens).toBe(3000);
  });
});
