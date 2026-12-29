import { describe, expect, it } from "vitest";
import { askedBefore, plan, ready, SHORT_SLO, SHORT_TOPIC, type Slo, type Written } from "../../src/live-test";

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
  it("asks two questions on one SLO, never a full test", () => {
    const slots = plan(SHORT_SLO, [slo("1.1.1", "understand", 2)], 5);
    expect(slots.map((s) => s.type)).toEqual(["mcq", "mcq"]);
    expect(slots.every((s) => s.slo === "1.1.1" && s.idea)).toBe(true);
  });

  it("uses every SLO before it repeats one, and prefers what the board asked", () => {
    const seven = ["a", "b", "c", "d", "e", "f", "g"].map((c) => slo(c));
    expect(new Set(plan(SHORT_TOPIC, seven, 5).map((s) => s.slo)).size).toBe(7);
    let often = 0;
    for (let i = 0; i < 400; i++) if (plan([{ type: "mcq", marks: 1, count: 1 }], [slo("a"), slo("b", "understand", 4)], 8)[0]!.slo === "b") often++;
    expect(often).toBeGreaterThan(260);
  });

  it("always takes the most repeated ideas first, whatever chance says", () => {
    const topic = [slo("a", "remember", 5), slo("b", "understand", 4), slo("c", "understand", 3), slo("d", "understand", 2), ...["e", "f", "g", "h", "i", "j"].map((c) => slo(c))];
    for (let i = 0; i < 200; i++) {
      const slots = plan(SHORT_TOPIC, topic, 5);
      expect(slots).toHaveLength(7);
      expect(slots.map((s) => s.idea?.title)).toEqual(expect.arrayContaining(["idea a", "idea b", "idea c"]));
      // The written ones go to ideas that ask for more than a definition.
      expect(slots.find((s) => s.idea?.title === "idea a")!.type).toBe("mcq");
      // With room for two, the two most repeated.
      expect(plan([{ type: "mcq", marks: 1, count: 2 }], topic, 5).map((s) => s.idea?.title).sort()).toEqual(["idea a", "idea b"]);
    }
  });

  it("takes them all when the only room left is a written question", () => {
    const only = [slo("a", "remember", 5), slo("b", "remember", 4)];
    expect(plan([{ type: "crq", marks: 3, count: 1 }, { type: "mcq", marks: 1, count: 1 }], only, 5).map((s) => s.idea?.title).sort()).toEqual(["idea a", "idea b"]);
    expect(plan(SHORT_TOPIC, [], 5)).toEqual([]);
  });
});

describe("askedBefore", () => {
  const ideas = [{ title: "Kc: writing the expression", years: 5 }, { title: "Never asked", years: 0 }];
  it("counts only an idea the SLO really has", () => {
    expect(askedBefore("kc, writing the expression", ideas, 5)).toEqual({ years: 5, papers: 5 });
    for (const named of [undefined, "Never asked", "Something the AI made up", "–"]) expect(askedBefore(named, ideas, 5)).toBeNull();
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
