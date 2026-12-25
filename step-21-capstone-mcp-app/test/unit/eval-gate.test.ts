import { describe, expect, it } from "vitest";
import { gateFailures } from "../../evals/gate.ts";

// Step 18: the release gate must block a drop, and must not pass a run that
// never happened.
describe("eval release gate", () => {
  const baseline = { choice: 1, live: 1 };

  it("passes when every part meets its baseline", () => {
    expect(gateFailures(baseline, { choice: { passed: 30, total: 30 }, live: { passed: 11, total: 11 } })).toEqual([]);
  });

  it("blocks a drop", () => {
    const failures = gateFailures(baseline, { choice: { passed: 29, total: 30 }, live: { passed: 11, total: 11 } });
    expect(failures).toEqual(["choice: 29/30 is below the baseline of 100%"]);
  });

  it("blocks a part with no results", () => {
    expect(gateFailures(baseline, { choice: { passed: 30, total: 30 } })).toHaveLength(1);
  });
});
