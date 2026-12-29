import { notation } from "../notation";
import { plain } from "../untrusted";

// Formula for words inside a picture. SVG has no sub or sup, so small numbers are
// moved by hand, and the text after them is moved back.
export function SvgFormula({ text, max }: { text: string; max: number }) {
  let now = 0;
  return (
    <>
      {notation(plain(text, max)).map((p, i) => {
        const to = p.at === "low" ? 0.25 : p.at === "high" ? -0.4 : 0;
        const dy = to - now;
        now = to;
        // dy is in this piece's own size, so a small piece needs a larger number.
        return (
          <tspan key={i} dy={dy ? `${p.at ? dy / 0.75 : dy}em` : undefined} fontSize={p.at ? "75%" : undefined}>
            {p.text}
          </tspan>
        );
      })}
    </>
  );
}
