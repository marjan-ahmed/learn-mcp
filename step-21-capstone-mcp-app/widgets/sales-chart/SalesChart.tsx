import { useMemo } from "react";
import type { SalesSummaryOutput } from "../../src/sales/summary-schema";
import { BarChart, DataTable, Figures, KpiCard, KpiRow, Notice, Panel, type ChartRow, type Column } from "../shared/components";
import { formatAmount, formatCount, formatMonth, formatMonthParts, formatPeriod } from "../shared/format";
import { plain } from "../shared/untrusted";
import { textOf } from "../shared/tool-result";
import { useStockroomApp, type ToolResult } from "../shared/use-stockroom-app";

// The get_sales_summary page: the period's totals as KPI cards, then a chart
// (columns for months, ranked bars for products and customers), then the
// exact figures. Built from the shared component library.

// One row to draw, whichever way the result was grouped.
type Row = ChartRow & { orders: number; units: number };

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
    const base = { orders: num(g.orders), units: num(g.units), value: num(g.revenue) };
    if (summary.group_by === "month") {
      const month = str(g.month);
      const parts = formatMonthParts(month, locale);
      // The year goes under the first column and under every January.
      const showYear = i === 0 || month.endsWith("-01");
      return { key: month || String(i), label: formatMonth(month, locale), tick: parts.month, tickSub: showYear ? parts.year : undefined, ...base };
    }
    if (summary.group_by === "product") return { key: String(g.product_id ?? i), label: plain(str(g.product)), sub: plain(str(g.category)) || null, ...base };
    return { key: String(g.customer_id ?? i), label: plain(str(g.customer)), sub: plain(str(g.city)) || null, ...base };
  });
}

export function SalesChart() {
  const { connectError, result, cancelled, hostContext } = useStockroomApp("Stockroom sales chart");
  const locale = hostContext?.locale;

  const summary = useMemo(() => (result && !result.isError ? readSummary(result) : null), [result]);
  const rows = useMemo(() => (summary ? toRows(summary, locale) : []), [summary, locale]);

  if (connectError) return <Notice kind="error">This chart couldn't connect to the chat. The figures are in the reply as text.</Notice>;
  if (cancelled) return <Notice kind="note">The sales lookup was stopped before it finished.</Notice>;
  if (!result) return <Notice kind="loading">Loading sales…</Notice>;
  if (result.isError) return <Notice kind="error">{textOf(result) || "The sales figures couldn't be loaded."}</Notice>;
  if (!summary) return <Notice kind="error">The sales figures arrived in a shape this chart doesn't know. They are in the reply as text.</Notice>;
  if (rows.length === 0) return <Notice kind="empty">No sales for this period yet.</Notice>;

  const isMonth = summary.group_by === "month";
  const nameHeader = isMonth ? "Month" : summary.group_by === "product" ? "Product" : "Customer";
  const columns: Column<Row>[] = [
    { key: "name", header: nameHeader, rowHeader: true, cell: (r) => r.label },
    { key: "orders", header: "Orders", align: "end", cell: (r) => formatCount(r.orders, locale) },
    { key: "units", header: "Units", align: "end", cell: (r) => formatCount(r.units, locale) },
    { key: "revenue", header: "Revenue", align: "end", cell: (r) => formatAmount(r.value, locale) },
  ];

  return (
    <Panel
      title={TITLES[summary.group_by]}
      scope={formatPeriod(summary.period, locale)}
      footer={
        summary.truncated ? (
          <span>
            Showing {formatCount(rows.length, locale)} of {formatCount(summary.totalGroups, locale)}. Ask for a date range or a smaller list to see the rest.
          </span>
        ) : undefined
      }
    >
      <div className="sc-kpis">
        <KpiRow>
          <KpiCard label="Revenue" value={summary.totals.revenue} format="amount" locale={locale} />
          <KpiCard label="Orders" value={summary.totals.orders} format="count" locale={locale} />
          <KpiCard label="Average order" value={summary.totals.average_order_value} format="amount" locale={locale} />
        </KpiRow>
      </div>

      <BarChart variant={isMonth ? "columns" : "ranked"} rows={rows} locale={locale} />

      <Figures>
        <DataTable columns={columns} rows={rows} rowKey={(r) => r.key} caption={TITLES[summary.group_by]} />
      </Figures>
    </Panel>
  );
}
