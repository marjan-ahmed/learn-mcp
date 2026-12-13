import { useMemo } from "react";
import type { SalesSummaryOutput } from "../../src/sales/summary-schema";
import { formatAmount, formatCompact, formatCount, formatDate, formatMonth, formatMonthParts } from "../shared/format";
import { plain } from "../shared/untrusted";
import { textOf } from "../shared/tool-result";
import { useStockroomApp, type ToolResult } from "../shared/use-stockroom-app";

// One row to draw, whichever way the result was grouped.
type Row = { key: string; label: string; sub: string | null; orders: number; units: number; revenue: number; monthKey?: string };

const TITLES: Record<SalesSummaryOutput["group_by"], string> = {
  month: "Revenue by month",
  product: "Best-selling products by revenue",
  customer: "Best customers by revenue",
};

// structuredContent crosses the host, so check its shape before trusting it.
function readSummary(result: ToolResult): SalesSummaryOutput | null {
  const data = result.structuredContent as Partial<SalesSummaryOutput> | undefined;
  if (!data || !Array.isArray(data.groups) || !data.totals || !data.period) return null;
  if (data.group_by !== "month" && data.group_by !== "product" && data.group_by !== "customer") return null;
  return data as SalesSummaryOutput;
}

const num = (v: unknown): number => (typeof v === "number" ? v : 0);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function toRows(summary: SalesSummaryOutput, locale: string | undefined): Row[] {
  return summary.groups.map((g, i) => {
    const base = { orders: num(g.orders), units: num(g.units), revenue: num(g.revenue) };
    if (summary.group_by === "month") return { key: str(g.month) || String(i), monthKey: str(g.month), label: formatMonth(str(g.month), locale), sub: null, ...base };
    if (summary.group_by === "product") return { key: String(g.product_id ?? i), label: plain(str(g.product)), sub: plain(str(g.category)) || null, ...base };
    return { key: String(g.customer_id ?? i), label: plain(str(g.customer)), sub: plain(str(g.city)) || null, ...base };
  });
}

function describePeriod(period: SalesSummaryOutput["period"], locale: string | undefined): string {
  if (period.from && period.to) return `${formatDate(period.from, locale)} to ${formatDate(period.to, locale)}`;
  if (period.from) return `From ${formatDate(period.from, locale)}`;
  if (period.to) return `Up to ${formatDate(period.to, locale)}`;
  return "All time";
}

export function SalesChart() {
  const { connectError, result, cancelled, hostContext } = useStockroomApp("Stockroom sales chart");
  const locale = hostContext?.locale;

  const summary = useMemo(() => (result && !result.isError ? readSummary(result) : null), [result]);
  const rows = useMemo(() => (summary ? toRows(summary, locale) : []), [summary, locale]);
  const largest = useMemo(() => rows.reduce((max, r) => Math.max(max, r.revenue), 0), [rows]);

  if (connectError) {
    return <p className="sc-note sc-note--error">This chart couldn't connect to the chat. The figures are in the reply as text.</p>;
  }
  if (cancelled) return <p className="sc-note">The sales lookup was stopped before it finished.</p>;
  if (!result) {
    return (
      <p className="sc-note" role="status">
        Loading sales…
      </p>
    );
  }
  if (result.isError) {
    return (
      <p className="sc-note sc-note--error" role="alert">
        {textOf(result) || "The sales figures couldn't be loaded."}
      </p>
    );
  }
  if (!summary) return <p className="sc-note sc-note--error">The sales figures arrived in a shape this chart doesn't know. They are in the reply as text.</p>;
  if (rows.length === 0) return <p className="sc-note">No sales for this period yet.</p>;

  const isMonth = summary.group_by === "month";
  // Heights are shares of the biggest bar; a tiny but real value still shows.
  const share = (revenue: number) => (largest > 0 ? Math.max(1.5, (revenue / largest) * 100) : 0);
  // Past 12 months even short labels no longer fit side by side: show every other one.
  const thinLabels = isMonth && rows.length > 12;

  return (
    <section className="sc" aria-labelledby="sc-title">
      <header className="sc-head">
        <h1 id="sc-title" className="sc-title">
          {TITLES[summary.group_by]}
        </h1>
        <p className="sc-scope">{describePeriod(summary.period, locale)}</p>
      </header>

      <dl className="sc-totals">
        <div>
          <dt>Orders</dt>
          <dd>{formatCount(summary.totals.orders, locale)}</dd>
        </div>
        <div>
          <dt>Revenue</dt>
          <dd>{formatAmount(summary.totals.revenue, locale)}</dd>
        </div>
        <div>
          <dt>Average order</dt>
          <dd>{summary.totals.average_order_value === null ? "n/a" : formatAmount(summary.totals.average_order_value, locale)}</dd>
        </div>
      </dl>

      {isMonth ? (
        // Columns, oldest to newest, like a timeline. Decorative: the exact
        // figures are in the table below, which screen readers get too.
        <div className="sc-columns" aria-hidden="true">
          {rows.map((r, i) => {
            const parts = formatMonthParts(r.monthKey ?? "", locale);
            // The year goes under the first column and under every January.
            const showYear = i === 0 || r.monthKey?.endsWith("-01");
            const hidden = thinLabels && i % 2 === 1;
            return (
              <div className="sc-col" key={r.key} title={`${r.label}: ${formatAmount(r.revenue, locale)}`}>
                {rows.length <= 12 && <span className="sc-col-value">{formatCompact(r.revenue, locale)}</span>}
                <span className="sc-col-bar" style={{ blockSize: `${share(r.revenue)}%` }} />
                <span className="sc-col-label">
                  {hidden ? "" : parts.month}
                  {!hidden && showYear && <span className="sc-col-year">{parts.year}</span>}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        // Rows, best first: name, then the bar, with the revenue at the end.
        <ul className="sc-rows" aria-hidden="true">
          {rows.map((r) => (
            <li className="sc-row" key={r.key}>
              <span className="sc-row-name">
                {/* React renders names as text, never as HTML. */}
                {r.label}
                {r.sub && <span className="sc-row-sub">{r.sub}</span>}
              </span>
              <span className="sc-row-value">{formatAmount(r.revenue, locale)}</span>
              <span className="sc-row-bar">
                <span style={{ inlineSize: `${share(r.revenue)}%` }} />
              </span>
            </li>
          ))}
        </ul>
      )}

      {summary.truncated && (
        <p className="sc-more">
          Showing {formatCount(rows.length, locale)} of {formatCount(summary.totalGroups, locale)}. Ask for a date range or a smaller list to see the rest.
        </p>
      )}

      <details className="sc-figures">
        <summary>Show the figures</summary>
        <table>
          <caption className="sr-only">{TITLES[summary.group_by]}</caption>
          <thead>
            <tr>
              <th scope="col">{isMonth ? "Month" : summary.group_by === "product" ? "Product" : "Customer"}</th>
              <th scope="col" className="sc-num">
                Orders
              </th>
              <th scope="col" className="sc-num">
                Units
              </th>
              <th scope="col" className="sc-num">
                Revenue
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row">{r.label}</th>
                <td className="sc-num">{formatCount(r.orders, locale)}</td>
                <td className="sc-num">{formatCount(r.units, locale)}</td>
                <td className="sc-num">{formatAmount(r.revenue, locale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
