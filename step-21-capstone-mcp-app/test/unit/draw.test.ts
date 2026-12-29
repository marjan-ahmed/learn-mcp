import { describe, expect, it } from "vitest";
import { drawSlo, read } from "../../src/draw";
import { problems } from "../../widgets/shared/visual/check";

const page = ["Raising the pressure gives more ammonia. Cooling the mixture gives more ammonia too. If Q is less than K the reaction goes forward. Density is mass divided by volume. First add the acid, then filter the mixture, and last let it crystallise slowly. As the numerical value of Qc (8.0) is less than Kc (57.0), the reaction is not at equilibrium."];
const visual = (facts: unknown) => {
  const out = read(`\`\`\`json\n${JSON.stringify(facts)}\n\`\`\``, page, true);
  if (!out || !("visual" in out)) throw new Error(JSON.stringify(out));
  return out.visual;
};
const wrong = (facts: unknown) => (read(JSON.stringify(facts), page, true) as { wrong: string }).wrong;

const pressure = { name: "Yield of ammonia", when: "up", goes: "up", quote: "Raising the pressure gives more ammonia" };
const cooling = { name: "Yield of ammonia", when: "down", goes: "up", quote: "Cooling the mixture gives more ammonia" };
const effects = { kind: "effects", title: "Making ammonia", causes: [{ name: "Pressure", effects: [pressure] }, { name: "Temperature", effects: [cooling] }] };
const compare = { kind: "compare", title: "Which way?", first: "Reaction quotient (Qc)", second: "Equilibrium constant (Kc)", less: "The reaction goes from left to right, in the forward direction, until it settles", equal: "Equilibrium", more: "It goes back", quote: "If Q is less than K the reaction goes forward" };
const equation = { kind: "equation", title: "Density", result: "Density", unit: "g/cm3", formula: "m / V", inputs: [{ name: "m", label: "Mass", min: 1, max: 100, start: 20 }, { name: "V", label: "Volume", min: 1, max: 50, start: 10 }], quote: "Density is mass divided by volume" };
const step = (name: string, quote: string) => ({ name, detail: name, quote });
const steps = { kind: "steps", title: "Making a salt", steps: [step("Add", "First add the acid"), step("Filter", "then filter the mixture"), step("Crystallise", "last let it crystallise slowly")] };

describe("read", () => {
  it.each([["effects", effects], ["compare", compare], ["equation", equation], ["steps", steps]])("makes a drawing that passes the checks: %s", (_, facts) => {
    expect(problems(visual(facts), {}, true)).toEqual([]);
  });

  it("draws steps only for an SLO that asks for a flowchart", () => expect(read(JSON.stringify(steps), page)).toBeNull());

  it("compares on the book's own numbers, or shows no number at all", () => {
    // Slate once put Qc = 8 above Kc on a made-up scale and said the reaction reverses.
    const values_quote = "the numerical value of Qc (8.0) is less than Kc (57.0)";
    const real = visual({ ...compare, first_value: 8, second_value: 57, values_quote });
    expect(real.controls).toMatchObject([{ name: "q", start: 8, min: 0, max: 114 }]);
    const said = real.scene!.shapes.find((s) => s.text?.startsWith("The reaction goes from left"))!;
    expect(said.show).toBe("q < 57");
    expect(problems(real)).toEqual([]);
    for (const more of [{}, { first_value: 57, second_value: 8, values_quote }, { first_value: 9, second_value: 57, values_quote }, { first_value: 8, second_value: 57, values_quote: "Qc is 8 and Kc is 57 in a made-up line" }]) {
      const plain = visual({ ...compare, ...more });
      expect(plain.controls![0]!.choices).toEqual(["Less", "Equal", "More"]);
      // What the student reads, not where it sits.
      expect([plain.try_this, plain.controls![0]!.label, ...plain.scene!.shapes.map((x) => x.text ?? "")].join(" ")).not.toMatch(/\d/);
      expect(plain.readouts).toBeUndefined();
      expect(problems(plain)).toEqual([]);
    }
  });

  it("turns 'cooling gives more' into a bar that shrinks as temperature rises", () => {
    const bars = visual(effects).scene!.shapes.filter((s) => s.kind === "box");
    expect(bars.map((b) => b.color)).toEqual(["green", "orange"]);
  });

  it("leaves out an effect that isn't on the page, and draws nothing from none", () => {
    const invented = { ...pressure, name: "Cost", quote: "Raising the pressure costs a great deal" };
    const drawn = visual({ ...effects, causes: [{ name: "Pressure", effects: [pressure, invented] }] });
    expect(JSON.stringify(drawn)).not.toContain("Cost");
    expect(wrong({ ...effects, causes: [{ name: "Pressure", effects: [invented] }] })).toContain("not in the passages");
    expect(wrong({ ...steps, steps: [...steps.steps, step("Sell it", "take it to the nearest market")] })).toContain("not in the passages");
  });

  it("refuses one effect that goes two ways, sums it can't work out, and anything that isn't JSON", () => {
    expect(wrong({ ...effects, causes: [{ name: "Pressure", effects: [pressure, { ...pressure, goes: "down" }] }] })).toContain("two different ways");
    expect(wrong({ ...equation, formula: "m / (V - 1)" })).toContain("no answer");
    expect(wrong({ ...equation, formula: "mass / V" })).toContain("formula");
    expect(read("Sorry, I can't.", page)).toMatchObject({ wrong: expect.any(String) });
    expect(read('{"kind":"none"}', page)).toBeNull();
  });
});

describe("drawSlo", () => {
  const slo = { text: "Making ammonia", command_word: "explain" };
  const model = (...replies: unknown[]) => {
    const seen: unknown[] = [];
    return { seen, AI: { run: async (_: string, input: unknown) => (seen.push(structuredClone(input)), { choices: [{ message: { content: JSON.stringify(replies.shift()) } }] }) } };
  };

  it("asks once more after a mistake, then shows none", async () => {
    const bad = { ...compare, quote: "nothing like this is printed" };
    const fixed = model(bad, compare);
    expect(await drawSlo(fixed, slo, page)).toMatchObject({ tries: 2, visual: { title: "Which way?" } });
    expect(JSON.stringify(fixed.seen[1])).toContain("not in the passages");
    const never = model(bad, bad, compare);
    expect(await drawSlo(never, slo, page)).toMatchObject({ tries: 2, visual: null });
    expect(never.seen).toHaveLength(2);
  });
});
