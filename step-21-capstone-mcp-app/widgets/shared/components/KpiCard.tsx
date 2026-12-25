import type { ReactNode } from "react";
import { formatAmount, formatCount } from "../format";

// One headline number, and how it compares with the period before.
//
// The comparison is drawn as a fill gauge, like a stock level on a shelf
// label: the filled bar is this period, the tick is the period before, both
// on the same scale. It shows "more or less than last time, and by how much"
// without red and green arrows, so it reads the same in every host theme and
// for colour-blind users. The exact change is written beside it as text.
export type KpiFormat = "amount" | "count";

export type KpiCardProps = {
  label: string;
  value: number | null;
  format: KpiFormat;
  // The same figure for the period before, to compare with. Leave it out (or
  // null) and the card shows the number alone.
  previous?: number | null;
  // How to name the period before, for example "Sep 2026" or "last quarter".
  previousLabel?: string;
  locale: string | undefined;
};

const show = (value: number, format: KpiFormat, locale: string | undefined) =>
  format === "amount" ? formatAmount(value, locale) : formatCount(value, locale);

export function KpiCard({ label, value, format, previous, previousLabel = "the period before", locale }: KpiCardProps) {
  const hasCompare = value !== null && typeof previous === "number";
  const scale = hasCompare ? Math.max(value, previous!, 0) : 0;
  const nowShare = scale > 0 ? (Math.max(value ?? 0, 0) / scale) * 100 : 0;
  const thenShare = scale > 0 ? (Math.max(previous ?? 0, 0) / scale) * 100 : 0;

  let change: string | null = null;
  let direction: "up" | "down" | "flat" = "flat";
  if (hasCompare) {
    const diff = value - previous!;
    direction = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
    if (previous === 0) change = diff === 0 ? "Same as" : "New compared with";
    else {
      const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0, signDisplay: "exceptZero" }).format(diff / Math.abs(previous!));
      change = diff === 0 ? "Same as" : `${pct} vs`;
    }
  }

  return (
    <div className="sr-kpi">
      <dt className="sr-kpi-label">{label}</dt>
      <dd className="sr-kpi-figure">{value === null ? "n/a" : show(value, format, locale)}</dd>
      {hasCompare && (
        <dd className={`sr-kpi-change sr-kpi-change--${direction}`}>
          <span className="sr-kpi-gauge" aria-hidden="true">
            <span className="sr-kpi-gauge-now" style={{ inlineSize: `${nowShare}%` }} />
            <span className="sr-kpi-gauge-then" style={{ insetInlineStart: `${thenShare}%` }} />
          </span>
          <span>
            {change} {previousLabel} ({show(previous!, format, locale)})
          </span>
        </dd>
      )}
    </div>
  );
}

// Two to four KpiCards in a row that wraps on a narrow chat column. A <dl>,
// so each label is tied to its figure for screen readers.
export function KpiRow({ children }: { children: ReactNode }) {
  return <dl className="sr-kpi-row">{children}</dl>;
}
