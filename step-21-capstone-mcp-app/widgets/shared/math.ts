const SIGNS: [RegExp, string][] = [
  // A group printed on several lines, such as an O above its double bond.
  [/\\(?:begin|end)\s*\{[^{}]*\}(?:\{[^{}]*\})?/g, " "],
  [/\\\\/g, " "],
  [/\\\|/g, "‖"],
  [/&/g, " "],
  [/\\x?(?:long)?rightarrow(?:\s*\[[^\]]*\])?/gi, " → "],
  [/\\(?:rightleftharpoons|leftrightarrow)/g, " ⇌ "],
  [/\\times/g, "×"],
  [/\\cdot/g, "·"],
  [/\\equiv/g, "≡"],
  [/\\(?:geq|ge)\b/g, "≥"],
  [/\\(?:leq|le)\b/g, "≤"],
  [/\\Delta/g, "Δ"],
  [/\\pi/g, "π"],
  [/\\sigma/g, "σ"],
  [/\\alpha/g, "α"],
  [/\\beta/g, "β"],
  [/\^?\\circ|\\degree/g, "°"],
];

// School formulas only: names, arrows and small numbers. Anything else loses
// its commands and keeps its letters.
export function plainMath(tex: string): string {
  let s = tex;
  for (const [sign, to] of SIGNS) s = s.replace(sign, to);
  for (let i = 0; i < 4; i++) {
    s = s.replace(/\\(?:text|mathrm|mathbf|textbf|ce|mathit)\s*\{([^{}]*)\}/g, "$1");
    s = s.replace(/\\(?:over|under)set\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$2($1)");
    s = s.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1/$2");
  }
  return s.replace(/\\[a-zA-Z]+/g, "").replace(/\\(.)/g, "$1");
}
