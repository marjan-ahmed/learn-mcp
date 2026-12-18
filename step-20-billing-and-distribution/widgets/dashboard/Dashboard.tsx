import { useMemo } from "react";
import type { DashboardOutput, DashboardPanel, PanelData } from "../../src/sales/dashboard-schema";
import { BarChart, DataTable, KpiCard, KpiRow, Notice, Panel, type ChartRow, type Column } from "../shared/components";
import { formatAmount, formatCount, formatDate, formatMonth, formatMonthParts, formatPeriod } from "../shared/format";
import { plain } from "../shared/untrusted";
import { textOf } from "../shared/tool-result";
import { useStockroomApp, type ToolResult } from "../shared/use-stockroom-app";

// The show_sales_dashboard page (step 19): the panels the model chose, in its
// order, each drawn by one component from the shared library. The page holds
// no logic about WHICH panels to show: the model chose them, and the server
// ran every query for the signed-in company. This page only draws.

// structuredContent crosses the host, so check its shape before trusting it.
const KINDS = new Set(["kpis", "chart", "table", "jobs", "events"]);
function readDashboard(result: ToolResult): DashboardOutput | null {
  const d = result.structuredContent as Partial<DashboardOutput> | undefined;
  if (!d || !d.period || !Array.isArray(d.panels)) return null;
  const ok = d.panels.every((p) => p && typeof p.title === "string" && p.data && KINDS.has((p.data as { kind?: string }).kind ?? ""));
  return ok ? (d as DashboardOutput) : null;
}

export function Dashboard() {
  const { connectError, result, cancelled, hostContext } = useStockroomApp("Stockroom sales dashboard");
  const locale = hostContext?.locale;
  const dashboard = useMemo(() => (result && !result.isError ? readDashboard(result) : null), [result]);

  if (connectError) return <Notice kind="error">This dashboard couldn't connect to the chat. The figures are in the reply as text.</Notice>;
  if (cancelled) return <Notice kind="note">The dashboard was stopped before it finished.</Notice>;
  if (!result) return <Notice kind="loading">Building your dashboard…</Notice>;
  if (result.isError) return <Notice kind="error">{textOf(result) || "The dashboard couldn't be built."}</Notice>;
  if (!dashboard) return <Notice kind="error">The dashboard arrived in a shape this page doesn't know. The figures are in the reply as text.</Notice>;

  // The comparison period is named once, in the header; each card then says
  // "vs previous period" instead of repeating the dates.
  const prev = dashboard.previous_period;

  return (
    <div className="db">
      <header className="db-head">
        <h1 className="db-title">Sales dashboard</h1>
        <p className="db-scope">
          {formatPeriod(dashboard.period, locale)}
          {dashboard.currency ? `, amounts in ${plain(dashboard.currency, 8)}` : ""}
        </p>
        {prev && <p className="db-scope">Compared with {formatPeriod(prev, locale)}</p>}
      </header>
      {dashboard.panels.map((p, i) => (
        <Panel key={`${p.panel}-${i}`} level={2} title={p.title} footer={p.truncated ? <span>Showing the first rows only. Ask about this on its own to see more.</span> : undefined}>
          <PanelBody panel={p} locale={locale} previousLabel="previous period" />
        </Panel>
      ))}
    </div>
  );
}

function PanelBody({ panel, locale, previousLabel }: { panel: DashboardPanel; locale: string | undefined; previousLabel: string | undefined }) {
  const data: PanelData = panel.data;
  switch (data.kind) {
    case "kpis":
      return (
        <KpiRow>
          {data.items.map((k) => (
            <KpiCard key={k.label} label={k.label} value={k.value} previous={k.previous} previousLabel={previousLabel} format={k.format} locale={locale} />
          ))}
        </KpiRow>
      );

    case "chart": {
      if (data.rows.length === 0) return <Notice kind="empty" inline>No sales in this period.</Notice>;
      const rows: ChartRow[] = data.rows.map((r, i) => {
        if (data.variant === "columns") {
          const parts = formatMonthParts(r.label, locale);
          return { key: r.key, label: formatMonth(r.label, locale), tick: parts.month, tickSub: i === 0 || r.label.endsWith("-01") ? parts.year : undefined, value: r.value };
        }
        return { key: r.key, label: plain(r.label), sub: r.detail ? plain(r.detail) : null, value: r.value, previous: r.previous };
      });
      return <BarChart variant={data.variant} rows={rows} locale={locale} />;
    }

    case "table": {
      if (data.rows.length === 0) return <Notice kind="empty" inline>Nothing to show for this period.</Notice>;
      type Row = (typeof data.rows)[number];
      const amountKey = data.columns.find((c) => c.format === "amount")?.key;
      const columns: Column<Row>[] = data.columns.map((c, i) => ({
        key: c.key,
        header: c.header,
        align: c.format === "amount" || c.format === "count" ? "end" : "start",
        rowHeader: i === 0,
        cell: (row) => {
          const v = row[c.key];
          if (v === null || v === undefined) return <span className="sr-quiet">none</span>;
          if (c.format === "amount" && typeof v === "number") {
            const flagged = data.highlight_at !== null && c.key === amountKey && v >= data.highlight_at;
            return (
              <span className={flagged ? "db-flag" : undefined}>
                {formatAmount(v, locale)}
                {flagged && <span className="sr-only"> (at or above the attention threshold)</span>}
              </span>
            );
          }
          if (c.format === "count" && typeof v === "number") return formatCount(v, locale);
          if (c.format === "id") return <span className="sr-nowrap sr-quiet">#{plain(v, 20)}</span>;
          if (c.format === "date" && typeof v === "string") return <span className="sr-nowrap">{formatDate(v, locale)}</span>;
          // Record text: React renders it as text; plain() drops hidden characters.
          return plain(v);
        },
      }));
      return <DataTable columns={columns} rows={data.rows} rowKey={(_, i) => i} caption={panel.title} />;
    }

    case "jobs":
      if (data.items.length === 0) return <Notice kind="empty" inline>No imports or reports in progress.</Notice>;
      return (
        <ul className="sr-list">
          {data.items.map((j) => (
            <li key={j.id}>
              <span>{plain(j.title)}</span>
              <span className="sr-status">{plain(j.status, 40)}</span>
              {j.detail && <span className="sr-list-detail">{plain(j.detail)}</span>}
            </li>
          ))}
        </ul>
      );

    case "events":
      if (data.items.length === 0) return <Notice kind="empty" inline>No recent activity.</Notice>;
      return (
        <ul className="sr-list">
          {data.items.map((e) => (
            <li key={e.id}>
              <span>{plain(e.summary)}</span>
              <span className="sr-quiet sr-nowrap">{formatDate(e.at.slice(0, 10), locale)}</span>
            </li>
          ))}
        </ul>
      );
  }
}
