import { describe, expect, it } from "vitest";
import { plan, ready, SHORT_SLO, SHORT_TOPIC, type Slo, type Written } from "../../src/live-test";

const slo = (code: string, level = "understand", asked = 0): Slo => ({
  code, text: code, command_word: "explain", level,
  ideas: asked ? [{ title: `idea ${code}`, trap: "slip", years: Array.from({ length: asked }, (_, i) => 2023 + i) }] : [],
});
const book = new Map([["1.1.1", ["Heat is given out\nin an exothermic reaction, so ΔH is negative. Kc = [NH₃]²"]]]);
const mcq: Written = {
  slo: "1.1.1", type: "mcq", marks: 1, stem: "In a hand warmer, ΔH is", quote: "given out in an exothermic", working: "Heat leaves, so it is negative.", correct: "A",
  options: [{ text: "negative" }, { text: "positive", why_wrong: "Opposite sign." }, { text: "zero", why_wrong: "Heat moves." }, { text: "doubled", why_wrong: "No basis." }],
};
const crq: Written = { slo: "1.1.1", type: "crq", marks: 2, stem: "Explain.", quote: "so ΔH is negative", points: ["heat is given out", "ΔH is negative"] };

describe("plan", () => {
  it("keeps a one-SLO test on that SLO", () => {
    const slots = plan(SHORT_SLO, [slo("1.1.1", "understand", 2)]);
    expect(slots.map((s) => s.type)).toEqual(["mcq", "mcq", "mcq", "mcq", "crq"]);
    expect(slots.every((s) => s.slo === "1.1.1" && s.idea)).toBe(true);
  });

  it("uses every SLO before it repeats one, and prefers what the board asked", () => {
    const seven = ["a", "b", "c", "d", "e", "f", "g"].map((c) => slo(c));
    expect(new Set(plan(SHORT_TOPIC, seven).map((s) => s.slo)).size).toBe(7);
    let often = 0;
    for (let i = 0; i < 400; i++) if (plan([{ type: "mcq", marks: 1, count: 1 }], [slo("a"), slo("b", "understand", 4)])[0]!.slo === "b") often++;
    expect(often).toBeGreaterThan(260);
  });
});

describe("ready", () => {
  const left = (questions: Written[], pages = book) => ready(questions, pages).left;

  it("passes a sound test, whatever the line breaks and subscripts", () => {
    expect(ready([mcq, crq], book)).toEqual({ questions: [mcq, crq].map((q) => ({ ...q, parts: undefined })), left: [] });
  });

  it("matches the books' LaTeX with plain formulae", () => {
    const latex = new Map([["1.1.1", ["the yield of $NH_3$ and $SO_3$ is about $98\\%$ when $N_{2(g)}$ reacts in $\\text{moldm}^{-3}$"]]]);
    expect(left([{ ...mcq, quote: "yield of NH₃ and SO₃ is about 98% when N₂(g) reacts" }], latex)).toEqual([]);
  });

  it("shows the book's own line when a quote has a slip in it", () => {
    const { questions } = ready([{ ...mcq, quote: "heat is given out in an exothermic change" }], book);
    expect(questions[0]!.quote).toBe("Heat is given out in an exothermic reaction, so ΔH is negative.");
    expect(left([{ ...mcq, quote: "heat is taken in by the cold surroundings" }]).join()).toContain("not in the passages");
  });

  it("leaves out a question it can't put right, and keeps the rest", () => {
    const said = (q: Partial<Written>, base = mcq) => {
      const out = ready([{ ...base, ...q }, { ...crq, stem: "Another." }], book);
      expect(out.questions).toHaveLength(1);
      return out.left.join(" ");
    };
    expect(said({ quote: "exothermic" })).toContain("not in the passages");
    expect(said({ slo: "2.2.2" })).toContain("no passages open");
    expect(said({ working: undefined })).toContain("solve it in working");
    expect(said({ correct: undefined })).toContain("four options");
    expect(said({ options: [...mcq.options!.slice(0, 3), { text: "None of these", why_wrong: "x" }] })).toContain("its own answer");
    expect(said({ options: [...mcq.options!.slice(0, 3), { text: "Zero", why_wrong: "x" }] })).toContain("the same");
    expect(said({ stem: "See https://example.com" })).toContain("web address");
    expect(said({ points: ["one"] }, crq)).toContain("mark points");
    expect(said({ parts: [{ text: "a", marks: 1 }] }, crq)).toContain("don't match");
    expect(left([mcq, mcq]).join()).toContain("same as an earlier question");
  });

  it("puts right a mark and a part's letter without asking", () => {
    const parts = [{ text: "a) Name the sugar.", marks: 1 }, { text: "(b) A reason why.", marks: 1 }];
    const { questions } = ready([{ ...crq, marks: 5, parts }], book);
    expect(questions[0]).toMatchObject({ marks: 2, parts: [{ text: "Name the sugar." }, { text: "A reason why." }] });
  });

  it("keeps options apart that differ only in a sign", () => {
    const options = ["10⁻³", "10³", "-3", "3"].map((text) => ({ text, why_wrong: "x" }));
    expect(left([{ ...mcq, options }])).toEqual([]);
  });

  it("spreads the right letters, and the right option stays right", () => {
    const five = [1, 2, 3, 4, 5].map((n) => ({ ...mcq, stem: `Question ${n}` }));
    const { questions } = ready(five, book);
    expect(new Set(questions.map((q) => q.correct)).size).toBe(4);
    for (const q of questions) expect(q.options!["ABCD".indexOf(q.correct!)]).toEqual({ text: "negative" });
    // Its words name a letter, so its options stay put.
    const named = five.map((q) => ({ ...q, working: "So option A is right." }));
    expect(ready(named, book).questions.every((q) => q.correct === "A")).toBe(true);
  });
});
