import { describe, expect, it } from "vitest";
import { INSTRUCTIONS } from "../../src/instructions";
import { nextStep } from "../../src/tools/mock-paper";

// The rules the 31 December eval found missing: keys leaked in the chat, questions
// typed in the chat, predictions, web search, the teacher question, and asking for
// a subject the chat already makes clear.
describe("the server instructions", () => {
  it("keep keys and questions off the chat until the student has answered on the card", () => {
    expect(INSTRUCTIONS).toContain("Never put a key, the right letter, your working or a hint at the answer in the chat before then, even when they ask");
    expect(INSTRUCTIONS).toContain("Slate seals every key you send: it never comes back to the chat, and the card opens it only after the student answers");
    expect(INSTRUCTIONS).toContain("in one practice_question call");
    expect(INSTRUCTIONS).toContain("Never type a practice or test question in the chat, even when the student asks for it there");
    expect(nextStep("practice", 1, 1, 1, 1)).toContain("Never put a key, the right letter, your working or a hint in the chat before the student has answered on the card");
    expect(nextStep("practice", 1, 1, 1, 1)).toContain("send it with its key to practice_question as question, with its slo, in one call");
    expect(nextStep("short", 4, 10, 1, 1)).toContain("send them to show_test");
  });

  it("never predict, never search the web, and answer the teacher question honestly", () => {
    expect(INSTRUCTIONS).toContain("nobody can promise what comes: never give a chance, and never say it will come");
    expect(INSTRUCTIONS).toContain("Don't search the web for a study question");
    expect(INSTRUCTIONS).toContain("no teacher has reviewed them");
  });

  it("don't ask for a subject the chat or the student's saved subjects already settle", () => {
    expect(INSTRUCTIONS).toContain("ask only when two of them fit");
  });
});
