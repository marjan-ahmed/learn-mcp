import { Fragment, type ReactNode } from "react";
import { plainMath } from "../math";

// A book passage as it is stored: plain text with the few marks the page reader
// leaves (bold, tables, headings, short formulas). It is drawn as React text,
// never as HTML, so nothing in a passage can run.
export function Passage({ text }: { text: string }) {
  const blocks = text.replace(/\r/g, "").split(/\n\s*\n/);
  return (
    <div className="sr-passage-text">
      {blocks.map((block, i) => {
        const lines = block.trim().split("\n");
        if (lines.length > 1 && lines.every((l) => l.trim().startsWith("|"))) return <Table key={i} lines={lines} />;
        return (
          <p key={i}>
            {lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(line.replace(/^#+\s*/, ""))}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function Table({ lines }: { lines: string[] }) {
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const [head, ...rows] = lines.filter((l) => !/^[\s|:-]+$/.test(l)).map(cells);
  return (
    <div className="sr-table-scroll">
      <table className="sr-table">
        <thead>
          <tr>{head?.map((c, i) => <th key={i} scope="col">{inline(c)}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j}>{inline(c)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function inline(text: string): ReactNode[] {
  return text.split(/(\$\$?[^$]+\$\$?|\*\*[^*]+\*\*)/).map((piece, i) => {
    if (piece.startsWith("**")) return <strong key={i}>{piece.slice(2, -2)}</strong>;
    if (piece.startsWith("$")) return <Fragment key={i}>{lowered(plainMath(piece.replace(/^\$+|\$+$/g, "")))}</Fragment>;
    return piece;
  });
}

// "CH_4" and "10^{-3}" with the number set low or high.
function lowered(s: string): ReactNode[] {
  return s.split(/([_^](?:\{[^{}]*\}|[A-Za-z0-9+-]))/).map((piece, i) => {
    const inner = () => piece.slice(1).replace(/[{}]/g, "");
    if (/^_./.test(piece)) return <sub key={i}>{inner()}</sub>;
    if (/^\^./.test(piece)) return <sup key={i}>{inner()}</sup>;
    return piece.replace(/[{}]/g, "");
  });
}
