import { describe, expect, it } from "vitest";
import { plainMath } from "../../widgets/shared/math";
import { formula, layout, parseSmiles } from "../../widgets/shared/smiles";

describe("drawing a structure from SMILES", () => {
  it.each([
    ["CCO", "C2H6O"],
    ["CC(=O)O", "C2H4O2"],
    ["C#CC", "C3H4"],
    ["CC(C)(C)C", "C5H12"],
    ["C1CCCCC1", "C6H12"],
    ["c1ccccc1", "C6H6"],
    ["Oc1ccccc1", "C6H6O"],
    ["C[CH2]", "C2H5"],
  ])("reads %s as %s and gives every atom its own place", (smiles, expected) => {
    const molecule = parseSmiles(smiles);
    expect(formula(molecule)).toBe(expected);
    const places = layout(molecule);
    for (const [i, p] of places.entries()) for (const q of places.slice(i + 1)) expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(40);
  });

  it("draws benzene with three double bonds, and keeps the carbon of COOH in the chain", () => {
    expect(parseSmiles("c1ccccc1").bonds.map((b) => b.order).sort()).toEqual([1, 1, 1, 2, 2, 2]);
    // The =O branches up, so the acid reads CH3, C, OH from left to right.
    expect(layout(parseSmiles("CC(=O)O"))[2]!.y).not.toBe(0);
  });

  it.each(["", "C(", "CX", "C1CC", "C(C)(C)(C)(C)C", "C1CC2CC1C2", "cc"])("refuses %j", (smiles) => {
    expect(() => layout(parseSmiles(smiles))).toThrow();
  });
});

describe("formulas in a passage", () => {
  it("become plain letters and signs", () => {
    expect(plainMath("\\text{CH}_4 \\longrightarrow \\text{C} + 2\\text{H}_2")).toMatch(/^CH_4\s+→\s+C \+ 2H_2$/);
    expect(plainMath("\\overset{a}{b}")).toBe("b(a)");
    expect(plainMath("\\begin{matrix} \\text{O} \\\\ \\| \\\\ \\text{—C—H} \\end{matrix}").replace(/\s+/g, " ").trim()).toBe("O ‖ —C—H");
  });
});
