import { describe, expect, it } from "vitest";
import { askedLine } from "../../src/asked";

describe("how often an idea was asked", () => {
  it("says in how many of the papers counted it came, and how often in each paper", () => {
    // SLO 11.5.1 as the trends file has it: 2019 P1; 2023 P1; 2024 P1 twice; 2025 P1; 2026 P1 and P2 part 5b.
    const iupac = { times: 7, years: [2026, 2025, 2024, 2023, 2019], paper1: 6, paper2: 1, papers: 5 };
    expect(askedLine(iupac)).toBe("came in 5 of the 5 past papers counted (2026, 2025, 2024, 2023, 2019): 6 MCQs in Paper I, 1 written question or part in Paper II");
    expect(askedLine({ times: 1, years: [2019], paper1: 1, paper2: 0, papers: 5 })).toBe("came in 1 of the 5 past papers counted (2019): 1 MCQ in Paper I");
    expect(askedLine({ times: 4, years: [2026, 2024], paper1: 0, paper2: 4, papers: 5 })).toBe("came in 2 of the 5 past papers counted (2026, 2024): 4 written questions or parts in Paper II");
  });

  it("never reads a count of questions as a count of papers, and shows nothing with no record", () => {
    const line = askedLine({ times: 8, years: [2026, 2025, 2024, 2023, 2019], paper1: 4, paper2: 4, papers: 5 });
    expect(line).not.toMatch(/8 times|asked 8/);
    expect(line).toContain("5 of the 5 past papers");
    expect(askedLine(null)).toBe("");
  });
});
