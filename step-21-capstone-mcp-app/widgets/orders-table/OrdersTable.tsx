import { useEffect, useMemo, useState } from "react";
import type { ListedOrder, ListOrdersOutput } from "../../src/sales/orders-schema";
import { DataTable, Notice, Panel, WeightBar, type Column } from "../shared/components";
import { formatAmount, formatCount, formatDate } from "../shared/format";
import { plain } from "../shared/untrusted";
import { textOf } from "../shared/tool-result";
import { useStockroomApp, type ToolResult } from "../shared/use-stockroom-app";

// The most rows the table keeps. 200 rows of 8 short fields is a few dozen KB,
// well inside what a chat iframe handles smoothly; past that, narrowing the
// dates is more useful than scrolling.
const MAX_ROWS = 200;

type Filters = ListOrdersOutput["filters"];

type LoadState = { kind: "idle" } | { kind: "loading" } | { kind: "failed"; message: string };

// structuredContent comes from our own tool, but it crosses the host, so check
// its shape before trusting it rather than crash on a surprise.
function readOrders(result: ToolResult): ListOrdersOutput | null {
  const data = result.structuredContent as Partial<ListOrdersOutput> | undefined;
  if (!data || !Array.isArray(data.orders) || data.filters === undefined) return null;
  return { orders: data.orders, nextCursor: data.nextCursor ?? null, filters: data.filters };
}

// The arguments to send back to list_orders for the next page: the same
// filters (the cursor is tied to them) and the same page size.
function nextPageArgs(filters: Filters, cursor: string, pageSize: number): Record<string, unknown> {
  const args: Record<string, unknown> = { cursor, limit: pageSize };
  if (filters.from !== null) args.from = filters.from;
  if (filters.to !== null) args.to = filters.to;
  if (filters.customer_id !== null) args.customer_id = filters.customer_id;
  if (filters.product_id !== null) args.product_id = filters.product_id;
  return args;
}

function describeFilters(filters: Filters, locale: string | undefined): string | null {
  const parts: string[] = [];
  if (filters.from && filters.to) parts.push(`${formatDate(filters.from, locale)} to ${formatDate(filters.to, locale)}`);
  else if (filters.from) parts.push(`From ${formatDate(filters.from, locale)}`);
  else if (filters.to) parts.push(`Up to ${formatDate(filters.to, locale)}`);
  if (filters.customer_id !== null) parts.push(`customer ${filters.customer_id}`);
  if (filters.product_id !== null) parts.push(`with product ${filters.product_id}`);
  return parts.length ? parts.join(", ") : null;
}

export function OrdersTable() {
  const { app, connectError, input, result, cancelled, hostContext } = useStockroomApp("Stockroom orders table");
  const locale = hostContext?.locale;

  const [orders, setOrders] = useState<ListedOrder[]>([]);
  const [filters, setFilters] = useState<Filters | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [load, setLoad] = useState<LoadState>({ kind: "idle" });

  // A new result from the model replaces the table (it may be a new search).
  useEffect(() => {
    if (!result) return;
    const data = readOrders(result);
    setOrders(data?.orders ?? []);
    setFilters(data?.filters ?? null);
    setCursor(data?.nextCursor ?? null);
    setLoad({ kind: "idle" });
  }, [result]);

  // The page size the model asked for, so "Load more" loads the same amount.
  const requested = input?.arguments?.limit;
  const pageSize = typeof requested === "number" ? requested : 20;

  // The bar under each total is scaled to the largest order on screen, so the
  // big orders stand out at a glance.
  const largest = useMemo(() => orders.reduce((max, o) => Math.max(max, o.total), 0), [orders]);

  // The widget calls list_orders itself, through the host. The host sends the
  // user's own token with it, so the server resolves the same company as for
  // the model's call: the widget never knows or sends a company ID.
  async function loadMore() {
    if (!app || !cursor || !filters) return;
    setLoad({ kind: "loading" });
    try {
      const page = await app.callServerTool({ name: "list_orders", arguments: nextPageArgs(filters, cursor, pageSize) });
      const data = page.isError ? null : readOrders(page);
      if (!data) {
        setLoad({ kind: "failed", message: textOf(page) || "The next page couldn't be read." });
        return;
      }
      const all = [...orders, ...data.orders].slice(0, MAX_ROWS);
      setOrders(all);
      setCursor(all.length >= MAX_ROWS ? null : data.nextCursor);
      setLoad({ kind: "idle" });
      // Quietly tell the model what the user is now looking at, so a follow-up
      // like "which of these is biggest?" refers to the rows on screen. Not
      // every host supports this, so check first; the table works either way.
      if (app.getHostCapabilities()?.updateModelContext) {
        const last = all[all.length - 1]!;
        void app
          .updateModelContext({
            content: [
              {
                type: "text",
                text: `The orders table now shows ${all.length} orders, from #${all[0]!.order_id} (${all[0]!.order_date}) back to #${last.order_id} (${last.order_date}).`,
              },
            ],
          })
          .catch(() => undefined);
      }
    } catch (err) {
      setLoad({ kind: "failed", message: err instanceof Error ? err.message : "The next page couldn't be loaded." });
    }
  }

  if (connectError) return <Notice kind="error">This table couldn't connect to the chat. The orders are in the reply as text.</Notice>;
  if (cancelled) return <Notice kind="note">The order lookup was stopped before it finished.</Notice>;
  if (!result) return <Notice kind="loading">Loading orders…</Notice>;
  if (result.isError) return <Notice kind="error">{textOf(result) || "The orders couldn't be loaded."}</Notice>;
  if (orders.length === 0) {
    const scoped = filters ? describeFilters(filters, locale) : null;
    return <Notice kind="empty">{scoped ? `No orders for ${scoped}.` : "No orders yet."}</Notice>;
  }

  const scope = filters ? describeFilters(filters, locale) : null;
  const full = orders.length >= MAX_ROWS;
  const canLoadMore = cursor !== null && Boolean(app?.getHostCapabilities()?.serverTools);

  // React renders every cell as text, never as HTML, so a customer name like
  // "<img onerror=...>" shows as those characters; plain() also drops hidden
  // and reordering characters (shared/untrusted.ts).
  const columns: Column<ListedOrder>[] = [
    { key: "date", header: "Date", cell: (o) => <span className="sr-nowrap">{formatDate(o.order_date, locale)}</span> },
    { key: "id", header: "Order", cell: (o) => <span className="sr-nowrap sr-quiet">#{o.order_id}</span> },
    {
      key: "customer",
      header: "Customer",
      cell: (o) => (
        <>
          <span className="sr-block">{plain(o.customer)}</span>
          <span className="sr-block sr-quiet">{plain(o.city)}</span>
        </>
      ),
    },
    { key: "lines", header: "Products", align: "end", optional: true, cell: (o) => formatCount(o.lines, locale) },
    { key: "units", header: "Units", align: "end", optional: true, cell: (o) => formatCount(o.units, locale) },
    {
      key: "total",
      header: "Total",
      align: "end",
      cell: (o) => (
        <>
          <span className="sr-strong">{formatAmount(o.total, locale)}</span>
          <WeightBar share={largest > 0 ? Math.max(2, (o.total / largest) * 100) : 0} />
        </>
      ),
    },
  ];

  return (
    <Panel
      title={`${formatCount(orders.length, locale)} ${orders.length === 1 ? "order" : "orders"}, newest first`}
      scope={scope}
      footer={
        <>
          {canLoadMore && (
            <button type="button" className="sr-button" onClick={loadMore} disabled={load.kind === "loading"}>
              {load.kind === "loading" ? "Loading…" : `Load ${pageSize} more`}
            </button>
          )}
          {!cursor && !full && <span>That's every order{scope ? " for this filter" : ""}.</span>}
          {full && <span>Showing the first {MAX_ROWS}. Ask for a shorter date range to see older orders.</span>}
          <span className="sr-only" role="status">
            {load.kind === "loading" ? "Loading more orders" : ""}
          </span>
          {load.kind === "failed" && <Notice kind="error" inline>{load.message}</Notice>}
        </>
      }
    >
      <DataTable
        columns={columns}
        rows={orders}
        rowKey={(o) => o.order_id}
        caption="Your company's orders, newest first. The bar under each total compares it with the largest order shown."
      />
    </Panel>
  );
}
