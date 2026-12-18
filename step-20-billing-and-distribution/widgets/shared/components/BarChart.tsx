import type { ReactNode } from "react";
import { formatAmount, formatCompact } from "../format";

// Revenue (or any amount) as bars, in one of two shapes:
//   "columns": over time, oldest to newest (months).
//   "ranked":  best first, one row per name (products, customers, cities).
// Pick by what the rows ARE, not by taste: time runs left to right, a ranking
// runs top to bottom. The bars are decorative (aria-hidden); the exact figures
// go in a Figures table under the chart, which screen readers get too.
export type ChartRow = {
  key: string;
  // The full name, for the tooltip and ranked rows (record text: plain() it).
  label: string;
  // Columns only: the short label under the column, and an optional second
  // line (the year where it changes).
  tick?: string;
  tickSub?: string;
  // Ranked only: a quiet second detail after the name (category, city).
  sub?: string | null;
  value: number;
  // The same row's value in the period before; ranked rows show it as a tick.
  previous?: number | null;
};

export type BarChartProps = {
  variant: "columns" | "ranked";
  rows: ChartRow[];
  locale: string | undefined;
};

export function BarChart({ variant, rows, locale }: BarChartProps) {
  const largest = rows.reduce((max, r) => Math.max(max, r.value, r.previous ?? 0), 0);
  // A tiny but real value still shows as a sliver.
  const share = (v: number) => (largest > 0 ? Math.max(1.5, (v / largest) * 100) : 0);

  if (variant === "columns") {
    // Past 12 columns even short labels no longer fit: label every other one.
    const thin = rows.length > 12;
    return (
      <div className="sr-columns" aria-hidden="true">
        {rows.map((r, i) => (
          <div className="sr-col" key={r.key} title={`${r.label}: ${formatAmount(r.value, locale)}`}>
            {rows.length <= 12 && <span className="sr-col-value">{formatCompact(r.value, locale)}</span>}
            <span className="sr-col-bar" style={{ blockSize: `${share(r.value)}%` }} />
            <span className="sr-col-label">
              {thin && i % 2 === 1 ? "" : r.tick}
              {!(thin && i % 2 === 1) && r.tickSub && <span className="sr-col-year">{r.tickSub}</span>}
            </span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <ul className="sr-ranked" aria-hidden="true">
      {rows.map((r) => (
        <li className="sr-ranked-row" key={r.key}>
          <span className="sr-ranked-name">
            {r.label}
            {r.sub && <span className="sr-ranked-sub">{r.sub}</span>}
          </span>
          <span className="sr-ranked-value">{formatAmount(r.value, locale)}</span>
          <span className="sr-ranked-track">
            <span className="sr-ranked-bar" style={{ inlineSize: `${share(r.value)}%` }} />
            {typeof r.previous === "number" && <span className="sr-ranked-then" style={{ insetInlineStart: `${share(r.previous)}%` }} />}
          </span>
        </li>
      ))}
    </ul>
  );
}

// The exact numbers behind a chart, folded away under "Show the figures".
export function Figures({ children }: { children: ReactNode }) {
  return (
    <details className="sr-figures">
      <summary>Show the figures</summary>
      {children}
    </details>
  );
}
