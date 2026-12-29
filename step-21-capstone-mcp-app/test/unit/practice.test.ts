import { describe, expect, it } from "vitest";
import { nextState, readyForSpecimen } from "../../src/practice";
import { revisionPlan } from "../../src/revision";

describe("a practice state", () => {
  it("is weak under half, learning in between, and passed on more than one lucky guess", () => {
    expect(nextState(null, { right: 0, answered: 1 })).toEqual({ state: "weak", weak_results: 1 });
    expect(nextState(null, { right: 1, answered: 2 })).toEqual({ state: "learning", weak_results: 0 });
    expect(nextState(null, { right: 1, answered: 1 })).toEqual({ state: "learning", weak_results: 0 });
    expect(nextState({ state: "learning", weak_results: 0 }, { right: 1, answered: 1 })).toEqual({ state: "passed", weak_results: 0 });
    expect(nextState(null, { right: 2, answered: 2 })).toEqual({ state: "passed", weak_results: 0 });
  });

  it("counts weak results until a good one", () => {
    const twice = nextState(nextState(null, { right: 0, answered: 2 }), { right: 0, answered: 1 });
    expect(twice).toEqual({ state: "weak", weak_results: 2 });
    expect(nextState(twice, { right: 1, answered: 2 })).toEqual({ state: "learning", weak_results: 2 });
    expect(nextState(twice, { right: 1, answered: 1 })).toEqual({ state: "learning", weak_results: 0 });
  });
});

describe("the revision plan", () => {
  const slo = (code: string, weak_results?: number) => ({ slo: code, text: code, command_word: "define", attempts: 1, percent: 90, weight: 1, periods: null, weak_results });
  it("moves an SLO up after two weak short tests, not after one", () => {
    const first = (all: ReturnType<typeof slo>[]) => revisionPlan(all, 1, new Date("2027-01-01T10:00:00Z"))[0]!.slos[0]!;
    expect(first([slo("a"), slo("b", 1)]).slo).toBe("a");
    expect(first([slo("a"), slo("b", 2)])).toMatchObject({ slo: "b", why: "90% so far, weak in 2 short tests" });
  });
});

describe("a specimen exam", () => {
  it("is suggested after three topics with three SLOs tried in each", () => {
    const tried = (...topics: number[]) => topics.flatMap((topic) => [{ topic }, { topic }, { topic }]);
    expect(readyForSpecimen(tried(9, 10))).toEqual([]);
    expect(readyForSpecimen([...tried(9, 10), { topic: 11 }])).toEqual([]);
    expect(readyForSpecimen(tried(11, 9, 10))).toEqual([9, 10, 11]);
  });
});
