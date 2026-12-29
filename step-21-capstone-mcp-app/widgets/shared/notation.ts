import { plainMath } from "./math";

// An assistant often types a formula the way a keyboard allows: k_f[HI]^2, H2SO4,
// Cu2+. This finds the parts that belong low or high, so a card can set them as a
// book does. It returns plain pieces, never HTML.
export type Piece = { text: string; at?: "low" | "high" };

const ELEMENTS =
  "He|Li|Be|Ne|Na|Mg|Al|Si|Cl|Ar|Ca|Sc|Ti|Cr|Mn|Fe|Co|Ni|Cu|Zn|Ga|Ge|As|Se|Br|Kr|Rb|Sr|Zr|Mo|Pd|Ag|Cd|Sn|Sb|Te|Xe|Cs|Ba|Pt|Au|Hg|Pb|Bi|Ra|Th|Pu|H|B|C|N|O|F|P|S|K|V|I|W|U";
// Element symbols, brackets and counts, then perhaps a charge. A sign is a charge
// only at the end of a word: H2+I2 is a sum, and C-H is a bond.
const FORMULA = new RegExp(`(?<![A-Za-z_^\\\\])((?:(?:${ELEMENTS})\\d*|\\((?:(?:${ELEMENTS})\\d*)+\\)\\d*)+)(?:([+-])(?![A-Za-z0-9(\\[]))?(?![A-Za-z])`, "g");
const MARKED = /([_^])(?:\{([^{}]*)\}|([+-]?\d+[+-]?|[+-]?[A-Za-z]+|[+-]))/g;

function chemistry(text: string): Piece[] {
  const out: Piece[] = [];
  let from = 0;
  for (const m of text.matchAll(FORMULA)) {
    const [whole, body = "", sign] = m;
    // Vitamin B12 is a name, not twelve borons.
    if ((!/\d/.test(body) && !sign) || /vitamins?\b[^.]{0,20}$/i.test(text.slice(0, m.index))) continue;
    out.push({ text: text.slice(from, m.index) });
    from = m.index + whole.length;
    let formula = body;
    let charge = sign ?? "";
    // Cu2+ is a charge of 2, NO3- is three oxygens, and SO42- is both.
    const size = sign && (new RegExp(`^(?:${ELEMENTS})(\\d)$`).exec(body)?.[1] ?? /\d(\d)$/.exec(body)?.[1]);
    if (size) {
      formula = body.slice(0, -1);
      charge = size + sign;
    }
    for (const part of formula.split(/(\d+)/)) if (part) out.push(/^\d/.test(part) ? { text: part, at: "low" } : { text: part });
    if (charge) out.push({ text: charge.replace("-", "−"), at: "high" });
  }
  out.push({ text: text.slice(from) });
  return out;
}

export function notation(text: string): Piece[] {
  const clean = text
    .replace(/\$+([^$]+)\$+/g, (_, tex: string) => plainMath(tex))
    .replace(/<=+>|<-+>/g, "⇌")
    .replace(/-+>/g, "→")
    .replace(/(\d) ?[x*] ?(?=10\^)/g, "$1 × ");
  const out: Piece[] = [];
  let from = 0;
  for (const m of clean.matchAll(MARKED)) {
    out.push(...chemistry(clean.slice(from, m.index)));
    from = m.index + m[0].length;
    out.push({ text: (m[2] ?? m[3] ?? "").replace(/-/g, "−"), at: m[1] === "_" ? "low" : "high" });
  }
  out.push(...chemistry(clean.slice(from)));
  return out.filter((p) => p.text !== "");
}
