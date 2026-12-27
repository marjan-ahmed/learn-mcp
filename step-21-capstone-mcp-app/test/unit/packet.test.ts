import { describe, expect, it } from "vitest";
import { answerRule, type PacketRow } from "../../src/packet";

const row: PacketRow = {
  code: "1.1.1", text: "Made up", command_word: "define", level: "remember", depth_note: null, examined: true, level_code: "ssc", rule: null,
  coverage: "full", body: { passages: [{ text: "Made up.", citation: { book: "Made-up Book", chapter: "One", pages: "1" } }] },
  errors: [], questions: [], structures: [], nearest: null,
};

describe("answerRule", () => {
  it("rules out extras, and says when there is no practice question", () => {
    expect(answerRule(row)).toContain("no quiz, question or mark scheme of your own");
    expect(answerRule(row)).toContain("Slate has no practice question for this SLO yet");
    expect(answerRule({ ...row, questions: ["MCQ (1)"] })).toContain("Slate has: MCQ (1). Get one with practice_question");
  });

  it("allows no hint from memory for an SLO with no approved passage", () => {
    expect(answerRule({ ...row, coverage: "not_covered", body: null })).toContain("no explanation, hint or key point from memory");
  });
});
