// Step 18: the release gate. A release is blocked when a part of the eval run
// scores below the pass rate in evals/baseline.json, or when a part that has a
// baseline did not run at all.
export type Score = { passed: number; total: number };
export type Baseline = Record<string, number>;

export function gateFailures(baseline: Baseline, scores: Record<string, Score>): string[] {
  return Object.entries(baseline).flatMap(([part, minimum]) => {
    const score = scores[part];
    if (!score || score.total === 0) return [`${part}: no results, so it cannot pass`];
    const rate = score.passed / score.total;
    // A tiny margin so that 29/30 compares equal to a baseline of 0.9667.
    if (rate >= minimum - 0.0001) return [];
    return [`${part}: ${score.passed}/${score.total} is below the baseline of ${Math.round(minimum * 100)}%`];
  });
}
