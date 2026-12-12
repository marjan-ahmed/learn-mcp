import { useEffect, useMemo, useState } from "react";
import type { ListedOrder, ListOrdersOutput } from "../../src/sales/orders-schema";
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

  if (connectError) {
    return <p className="ot-note ot-note--error">This table couldn't connect to the chat. The orders are in the reply as text.</p>;
  }
  if (cancelled) {
    return <p className="ot-note">The order lookup was stopped before it finished.</p>;
  }
  if (!result) {
    return (
      <p className="ot-note" role="status">
        Loading orders…
      </p>
    );
  }
  if (result.isError) {
    return (
      <p className="ot-note ot-note--error" role="alert">
        {textOf(result) || "The orders couldn't be loaded."}
      </p>
    );
  }
  if (orders.length === 0) {
    const scoped = filters ? describeFilters(filters, locale) : null;
    return <p className="ot-note">{scoped ? `No orders for ${scoped}.` : "No orders yet."}</p>;
  }

  const scope = filters ? describeFilters(filters, locale) : null;
  const full = orders.length >= MAX_ROWS;
  const canLoadMore = cursor !== null && Boolean(app?.getHostCapabilities()?.serverTools);

  return (
    <section className="ot" aria-labelledby="ot-title">
      <header className="ot-head">
        <h1 id="ot-title" className="ot-title">
          {formatCount(orders.length, locale)} {orders.length === 1 ? "order" : "orders"}, newest first
        </h1>
        {scope && <p className="ot-scope">{scope}</p>}
      </header>

      <div className="ot-scroll">
        <table className="ot-table">
          <caption className="sr-only">Your company's orders, newest first. The bar under each total compares it with the largest order shown.</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Order</th>
              <th scope="col">Customer</th>
              <th scope="col" className="ot-num ot-wide">
                Products
              </th>
              <th scope="col" className="ot-num ot-wide">
                Units
              </th>
              <th scope="col" className="ot-num">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.order_id}>
                <td className="ot-date">{formatDate(o.order_date, locale)}</td>
                <td className="ot-id">#{o.order_id}</td>
                <td>
                  {/* React renders these as text, never as HTML, so a customer
                      name like "<img onerror=...>" shows as those characters. */}
                  <span className="ot-customer">{plain(o.customer)}</span>
                  <span className="ot-city">{plain(o.city)}</span>
                </td>
                <td className="ot-num ot-wide">{formatCount(o.lines, locale)}</td>
                <td className="ot-num ot-wide">{formatCount(o.units, locale)}</td>
                <td className="ot-num">
                  <span className="ot-total">{formatAmount(o.total, locale)}</span>
                  <span className="ot-weight" aria-hidden="true">
                    <span style={{ inlineSize: `${largest > 0 ? Math.max(2, (o.total / largest) * 100) : 0}%` }} />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <footer className="ot-foot">
        {canLoadMore && (
          <button type="button" className="ot-more" onClick={loadMore} disabled={load.kind === "loading"}>
            {load.kind === "loading" ? "Loading…" : `Load ${pageSize} more`}
          </button>
        )}
        {!cursor && !full && <span className="ot-end">That's every order{scope ? " for this filter" : ""}.</span>}
        {full && <span className="ot-end">Showing the first {MAX_ROWS}. Ask for a shorter date range to see older orders.</span>}
        <span className="sr-only" role="status">
          {load.kind === "loading" ? "Loading more orders" : ""}
        </span>
        {load.kind === "failed" && (
          <span className="ot-fail" role="alert">
            {load.message}
          </span>
        )}
      </footer>
    </section>
  );
}
