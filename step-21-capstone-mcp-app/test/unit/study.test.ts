import { describe, expect, it } from "vitest";
import { daysUntil, revisionPlan, type RevisionInput } from "../../src/revision";
import { snippet } from "../../src/search";

describe("revision plan", () => {
  const slo = (code: string, percent: number | null, weight = 1, periods: number | null = null): RevisionInput => ({ slo: code, text: code, command_word: "define", attempts: percent === null ? 0 : 1, percent, weight, periods });
  const now = new Date("2027-01-01T10:00:00Z");

  it("puts the weakest and heaviest first, and mastered ones last", () => {
    const plan = revisionPlan([slo("good", 90, 10), slo("half", 50), slo("new", null), slo("heavy", 50, 3)], 2, now);
    expect(plan.map((w) => w.slos.map((s) => s.slo))).toEqual([["heavy", "new"], ["half", "good"]]);
    expect(plan.map((w) => [w.week, w.starts, w.periods])).toEqual([[1, "2027-01-01", null], [2, "2027-01-08", null]]);
  });

  it("sizes the weeks by the pacing guide", () => {
    const plan = revisionPlan([slo("long", null, 4, 6), slo("b", null, 3, 2), slo("c", null, 2, 2), slo("d", null, 1, 2)], 2, now);
    expect(plan.map((w) => [w.periods, w.slos.map((s) => s.slo)])).toEqual([[6, ["long"]], [6, ["b", "c", "d"]]]);
  });

  it("never skips a week, and leaves the spare one for the end", () => {
    const plan = revisionPlan(Array.from({ length: 16 }, (_, i) => slo(`s${i}`, null)), 17, now);
    expect(plan.map((w) => w.week)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
  });

  it("treats a half-filled guide as none", () => {
    expect(revisionPlan([slo("a", null, 1, 6), slo("b", null)], 1, now)[0]!.periods).toBeNull();
  });

  it("counts the days left to the exam", () => {
    expect(daysUntil("2027-01-03", new Date("2027-01-01T10:00:00Z"))).toBe(2);
    expect(daysUntil("2026-12-31", new Date("2027-01-01T10:00:00Z"))).toBeLessThan(1);
  });
});

describe("search snippets", () => {
  it("shows at most 25 words around the match", () => {
    const text = `${"filler ".repeat(60)}isomers share a formula ${"tail ".repeat(60)}`;
    const part = snippet(text, "what are isomers?");
    expect(part).toContain("isomers");
    expect(part.replace(/… ?| …/g, "").split(" ").length).toBeLessThanOrEqual(25);
  });
});
