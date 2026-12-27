import { GAP, label, layout, parseSmiles } from "../smiles";
import { plain } from "../untrusted";

// One molecule, drawn as SVG from its SMILES string. If the string can't be
// drawn, the name still shows, so the card never breaks over a picture.
export function Structure({ name, smiles, note }: { name: string; smiles: string; note: string | null }) {
  return (
    <figure className="sr-structure">
      <Drawing smiles={smiles} name={name} />
      <figcaption>
        <span className="sr-strong">{plain(name)}</span>
        {note && <span className="sr-quiet">{plain(note, 200)}</span>}
      </figcaption>
    </figure>
  );
}

const PAD = 30;
const CLEAR = 17; // how far a bond stops short of a letter

function Drawing({ smiles, name }: { smiles: string; name: string }) {
  let molecule, at;
  try {
    molecule = parseSmiles(smiles);
    at = layout(molecule);
  } catch {
    return null;
  }
  const xs = at.map((p) => p.x);
  const ys = at.map((p) => p.y);
  // Room on the right for a free bond.
  const free = molecule.atoms.some((a) => a.free) ? GAP * 0.6 : 0;
  const box = { x: Math.min(...xs) - PAD, y: Math.min(...ys) - PAD, w: Math.max(...xs) - Math.min(...xs) + 2 * PAD + free, h: Math.max(...ys) - Math.min(...ys) + 2 * PAD };

  return (
    <svg viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} style={{ maxInlineSize: `${box.w}px` }} role="img" aria-label={`Structure of ${plain(name)}`}>
      {molecule.bonds.flatMap((b, i) => {
        const [p, q] = [at[b.a]!, at[b.b]!];
        const length = Math.hypot(q.x - p.x, q.y - p.y);
        const [ux, uy] = [(q.x - p.x) / length, (q.y - p.y) / length];
        const offsets = b.order === 1 ? [0] : b.order === 2 ? [-2.5, 2.5] : [-4.5, 0, 4.5];
        return offsets.map((o) => (
          <line
            key={`${i}:${o}`}
            x1={p.x + ux * CLEAR - uy * o}
            y1={p.y + uy * CLEAR + ux * o}
            x2={q.x - ux * CLEAR - uy * o}
            y2={q.y - uy * CLEAR + ux * o}
          />
        ));
      })}
      {molecule.atoms.map((a, i) => (
        <g key={i}>
          {a.free > 0 && <line x1={at[i]!.x + CLEAR} y1={at[i]!.y} x2={at[i]!.x + GAP * 0.75} y2={at[i]!.y} />}
          <text x={at[i]!.x} y={at[i]!.y + 5} textAnchor="middle">
            {label(a).map((part, j) => (
              <tspan key={j} className={part.low ? "sr-low" : undefined} dy={part.low ? 4 : 0}>
                {part.text}
              </tspan>
            ))}
          </text>
        </g>
      ))}
    </svg>
  );
}
