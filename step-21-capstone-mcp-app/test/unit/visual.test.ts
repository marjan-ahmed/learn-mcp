import { describe, expect, it } from "vitest";
import { problems } from "../../widgets/shared/visual/check";
import { compile, show, template, typed } from "../../widgets/shared/visual/formula";
import { model, repeats } from "../../widgets/shared/visual/scene";
import type { Visual } from "../../widgets/shared/visual/types";
import { findIcons, ICONS, iconsFor, RATIOS } from "../../src/drawing/icons";
import guide from "../../src/skills/concept-drawings/SKILL.md?raw";
import { EXAMPLES } from "../visuals/examples";

const work = (text: string, env = {}) => compile(text, Object.keys(env))(env);

describe("formulas", () => {
  it.each([
    ["2 + 3 * 4", 14], ["-2^2", -4], ["2^3^2", 512], ["2^-1", 0.5], ["(1 + 2) * 3", 9], ["10 - 4 - 3", 3], ["sin(30)", 0.5], ["atan2(1, 1)", 45],
    ["log(1000)", 3], ["1 < 2 && 2 < 1 ? 5 : 6", 6], ["round(2.345, 2)", 2.35], ["1.5e3 / 3", 500], ["6 ÷ 2 × 5 − 1", 14], ["mod(-1, 5)", 4],
  ])("%s is %d", (text, value) => expect(work(text)).toBeCloseTo(value, 9));

  it("uses only the names it was given", () => {
    expect(work("m * v", { m: 2, v: 3 })).toBe(6);
    for (const text of ["speed", "constructor", "toString()", "m.x", "globalThis", "fetch(1)", "a=1", "2x", "1 +", "", "(1", "min(1)", "`1`", "m[0]"]) expect(() => work(text, { m: 1 }), text).toThrow();
    expect(() => work(`${"(".repeat(200)}1${")".repeat(200)}`)).toThrow("brackets");
    expect(() => work(`${"-".repeat(200)}1`)).toThrow("signs");
  });

  it("writes numbers the way a student reads them", () => {
    expect(show(6.67e-11)).toBe("6.67 × 10⁻¹¹");
    expect(show(-3)).toBe("−3");
    expect(show(2, 1)).toBe("2.0");
    expect(show(1 / 3)).toBe("0.33");
    expect(template("F = {m * a} N, {m|1} kg", ["m", "a"])({ m: 2, a: 5 })).toBe("F = 10 N, 2.0 kg");
    expect(template("{m > 1 || m < 0}", ["m"])({ m: 2 })).toBe("1");
    expect([typed(" 0,08 "), typed("two"), typed("")]).toEqual([0.08, null, null]);
  });
});

describe("the check before a student sees a drawing", () => {
  it.each(Object.entries(EXAMPLES))("passes a sound one: %s", (_name, v) => expect(problems(v, RATIOS, Boolean(v.steps))).toEqual([]));

  const base: Visual = {
    title: "Speed", try_this: "Move it",
    controls: [{ name: "v", label: "Speed", min: 0, max: 10, start: 5 }],
    scene: { x: [0, 10], y: [0, 10], shapes: [{ kind: "point", x: "v", y: 5 }] },
  };
  const shapes = (...list: NonNullable<Visual["scene"]>["shapes"]): Visual => ({ ...base, scene: { ...base.scene!, shapes: list } });

  it("accepts a number that only repeats its slider, and leaves it off the card", () => {
    const readouts = [{ label: "Speed", formula: " v " }, { label: "Double", formula: "v * 2" }];
    const v = { ...shapes({ kind: "point", x: "v", y: 5 }), readouts };
    expect(problems(v, RATIOS)).toEqual([]);
    expect(readouts.filter((x) => !repeats(v, x.formula)).map((x) => x.label)).toEqual(["Double"]);
  });


  it.each([
    ["an unknown name", shapes({ kind: "point", x: "speed", y: 5 }), "nothing is called speed"],
    ["a missing field", shapes({ kind: "circle", x: "v", y: 5 }), "it needs x, y, r"],
    ["a point that leaves the picture when a slider moves", shapes({ kind: "point", x: "2 * v", y: 5 }), "When v is 10, shapes[0] (point) is outside the picture"],
    ["words on top of each other", shapes({ kind: "point", x: "v", y: 2 }, { kind: "text", x: 5, y: 8, text: "Reactants" }, { kind: "text", x: 5.2, y: 8, text: "Products" }), "cover each other"],
    ["a control that does nothing", shapes({ kind: "point", x: 1, y: 5 }), "moving it changes nothing"],
    ["dividing by nothing", { ...base, readouts: [{ label: "Time", formula: "10 / v" }] }, 'When v is 0, the readout "Time" is not a number'],
    ["a drag that isn't a slider", shapes({ kind: "point", x: "v", drag_y: "height" }), "height is not a slider"],
    ["an answer off the list", { ...base, predict: { ask: "?", options: ["a", "b"], answer: 2, why: "." } }, "not one of its options"],
    ["a taken name", { ...base, controls: [{ name: "x", label: "X", min: 0, max: 1 }] }, "The name x is taken"],
    ["a loop that goes forward", { ...EXAMPLES.haber!, loop: { from: 0, to: 2, what: "gas" } }, "loop"],
    ["an icon there isn't", shapes({ kind: "point", x: "v", y: 5 }, { kind: "icon", icon: "dragon", x: 5, y: 5, w: 1 }), "no icon called dragon"],
    ["an icon over the edge", shapes({ kind: "point", x: "v", y: 5 }, { kind: "icon", icon: "sun", x: 0, y: 5, w: 3 }), "sun goes past the edge"],
    ["words on an icon", shapes({ kind: "point", x: "v", y: 1 }, { kind: "icon", icon: "sun", x: 5, y: 5, w: 3 }, { kind: "text", x: 5, y: 5, text: "Hot sun" }), "cover the icon sun"],
    ["a name wider than its box", shapes({ kind: "point", x: "v", y: 1 }, { kind: "box", x: 4, y: 5, w: 1, h: 2, text: "Large intestine" }), "wider than its box"],
    ["nothing to move or tap", { ...base, controls: [], scene: { ...base.scene!, shapes: [{ kind: "box", x: 1, y: 1, w: 4, h: 4 }] } }, "nothing to move or tap"],
    ["names joined by an arrow", { ...base, controls: [], readouts: [], values: [], scene: { ...base.scene!, shapes: [{ kind: "box", x: 1, y: 4, w: 3, h: 2, text: "Protein", about: "A long chain." }, { kind: "line", points: [[4.5, 5], [5.5, 5]], arrow: true }, { kind: "box", x: 6, y: 4, w: 3, h: 2, text: "Peptides", about: "Short chains." }] } }, "only names in boxes"],
    ["a slider that only its own number follows", { ...shapes({ kind: "point", x: 1, y: 5 }), readouts: [{ label: "Speed", formula: "v" }] }, "moving it changes nothing"],
    ["nothing to see", { title: "a", try_this: "b" }, "Give a scene"],
  ] as [string, Visual, string][])("sends back %s", (_name, v, reason) => expect(problems(v, RATIOS).join("\n")).toContain(reason));
});

describe("drawing", () => {
  it("keeps true circles and right angles when the scale is the same both ways", () => {
    const m = model(EXAMPLES.pythagoras!);
    expect(m.px(1) - m.px(0)).toBeCloseTo(m.py(0) - m.py(1), 6);
  });

  it("conserves momentum in its own numbers", () => {
    const m = model(EXAMPLES.momentum!);
    const env = m.env({ t2: 2, m1: 4, m2: 3 });
    expect(m.readouts[0]!(env)).toBeCloseTo(m.readouts[1]!(env), 9);
    expect(m.sum!.answer(env)).toBeCloseTo(12 / 7, 9);
  });

  it("never draws a repeated shape more than 150 times", () => {
    const m = model({ title: "a", try_this: "b", scene: { x: [0, 1], y: [0, 1], shapes: [{ kind: "circle", x: 0.5, y: 0.5, r: 0.1, repeat: 1e9 }] } });
    expect(m.draw({}).length).toBe(150);
  });
});

describe("icons", () => {
  it("are found by the thing or by its subject", () => {
    expect(findIcons("photosynthesis in a leaf")[0]).toBe("leaf");
    expect(findIcons("how the lungs exchange gases")).toContain("lungs");
    expect(findIcons("titration of an acid")).toContain("burette-on-stand");
    expect(findIcons("completing the square")).toEqual([]);
  });

  it("go to the card as images, with the credit their licence asks for", () => {
    const sent = iconsFor(EXAMPLES.photosynthesis!);
    expect(Object.keys(sent).sort()).toEqual(["leaf", "sun"]);
    for (const i of Object.values(sent)) expect(i.src).toMatch(/^data:image\/svg\+xml;base64,[\w+/=]+$/);
    expect(sent.leaf!.credit).toBeUndefined();
    expect(sent.sun!.credit).toContain("Servier (CC BY 3.0)");
  });

  it("hold nothing that could act or load, and only licences that ask for a credit at most", () => {
    for (const [name, i] of Object.entries(ICONS)) {
      expect(["CC0", "MIT", "BSD", "CC BY 3.0", "CC BY 4.0"], name).toContain(i.licence);
      const [icon] = Object.values(iconsFor({ title: "a", try_this: "b", scene: { x: [0, 1], y: [0, 1], shapes: [{ kind: "icon", icon: name, x: 0, y: 0, w: 1 }] } }));
      const svg = Buffer.from(icon!.src.split(",")[1]!, "base64").toString("utf8");
      expect(svg, name).toMatch(/^<svg[\s\S]*<\/svg>$/);
      expect(svg, name).not.toMatch(/<script|<foreignObject|<image|<!ENTITY|\son\w+\s*=|javascript:|(?:href|src)\s*=\s*["'](?!#)/i);
    }
  });
});

describe("a picture that is only names", () => {
  const box = (text: string, x: number) => ({ kind: "box" as const, x, y: 10, w: 7, h: 3, text, about: "What it is." });
  // The two drawings Claude made in the live try of 29 December 2026.
  const pepsin: Visual = {
    title: "How pepsin breaks protein into peptides in the stomach", try_this: "Tap each part.",
    scene: { x: [0, 34], y: [0, 23], shapes: [box("Protein", 4), { kind: "line", points: [[12, 11.5], [20, 11.5]], arrow: true }, box("Peptides", 22), { kind: "text", x: 17, y: 18, text: "Stomach acid, about pH 2" }] },
  };
  const quotient: Visual = {
    title: "How the direction of a reaction depends on Qc and Kc", try_this: "Drag Qc above and below 57.", controls: [{ name: "q", label: "Qc", min: 0, max: 100, start: 8 }],
    scene: { x: [0, 34], y: [0, 23], shapes: [box("Reactants", 4), box("Products", 22), { kind: "line", points: [["q < 57 ? 12 : 21", 14], ["q < 57 ? 21 : 12", 14]], arrow: true }] },
    readouts: [{ label: "Qc minus Kc", formula: "q - 57" }],
  };

  it("is sent back every time, unless the SLO asks for a flowchart", () => {
    for (const v of [pepsin, quotient]) {
      expect(problems(v, RATIOS).join()).toContain("only names in boxes");
      expect(problems(v, RATIOS, true)).toEqual([]);
    }
  });

  it("is also names laid over boxes, and a list of steps", () => {
    const bare = ({ text: _, ...b }: ReturnType<typeof box>) => b;
    const over: Visual = { ...pepsin, scene: { ...pepsin.scene!, shapes: [bare(box("", 4)), bare(box("", 22)), { kind: "text", x: 7.5, y: 11.5, text: "Protein" }, { kind: "text", x: 25.5, y: 11.5, text: "Peptides" }] } };
    expect(problems(over, RATIOS).join()).toContain("only names in boxes");
    expect(problems(EXAMPLES.haber!, RATIOS).join()).toContain("only a list of steps");
  });

  it("isn't one box pushed by arrows that change, or a real object among the names", () => {
    const force: Visual = { title: "A push", try_this: "Push harder.", controls: [{ name: "F", label: "Force", min: 1, max: 8, start: 3 }], scene: { x: [0, 34], y: [0, 23], shapes: [box("Block", 4), { kind: "line", points: [[12, 11], ["12 + F", 11]], arrow: true }] } };
    expect(problems(force, RATIOS)).toEqual([]);
    const withObject: Visual = { ...pepsin, scene: { ...pepsin.scene!, shapes: [...pepsin.scene!.shapes, { kind: "icon", icon: "stomach", x: 17, y: 5, w: 4 }] } };
    expect(problems(withObject, { ...RATIOS, stomach: 1 }).join()).not.toContain("only names");
  });
});

describe("a number beside a marker that moves", () => {
  // A live drawing had "Qc = 71" left of Kc = 57, and its marker on the right.
  const scale = (label: object): Visual => ({
    title: "Which way?", try_this: "Move Qc past Kc.", controls: [{ name: "n", label: "Products", min: 1, max: 9, start: 7 }], values: [{ name: "Q", formula: "n * 10" }],
    scene: { x: [0, 100], y: [0, 23], shapes: [{ kind: "line", points: [[0, 10], [100, 10]] }, { kind: "text", x: 57, y: 5, text: "Kc = 57" }, { kind: "circle", x: "Q", y: 10, r: 1, fill: true }, { kind: "text", y: 13, text: "Qc = {Q}", ...label } as never] },
  });
  it("is sent back when it stays still, however the name reaches the slider", () => expect(problems(scale({ x: 20 }), RATIOS).join()).toMatch(/"Qc = \{Q\}" stays still while the circle it names moves\. Give it the same x/));
  it("is fine when it moves too, or when it is a readout away from the scale", () => {
    expect(problems(scale({ x: "Q" }), RATIOS)).toEqual([]);
    expect(problems(scale({ x: 50, y: 20 }), RATIOS)).toEqual([]);
  });
});

describe("the patterns in the drawing guide", () => {
  const blocks = [...guide.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!) as Visual);
  it.each(blocks.map((v) => [v.title, v] as const))("works: %s", (_t, v) => expect(problems(v, RATIOS)).toEqual([]));
  it("are all here", () => expect(blocks).toHaveLength(4));
});
