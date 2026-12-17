import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { MAX_LINES, MAX_QUANTITY, type CreatedOrder } from "../../src/sales/create-order-schema";
import type { DraftView } from "../../src/sales/draft-schema";
import type { SalesSummaryOutput } from "../../src/sales/summary-schema";
import { DataTable, Field, FieldGroup, FormActions, FormAlert, Help, Notice, Panel, type Column } from "../shared/components";
import { formatAmount, formatDate } from "../shared/format";
import { plain } from "../shared/untrusted";
import { textOf } from "../shared/tool-result";
import { useStockroomApp, type ToolResult } from "../shared/use-stockroom-app";

// ---- Types and small helpers ------------------------------------------------

type Option = { id: number; label: string };
type Options = { customers: Option[]; products: Option[]; customersTruncated: boolean; productsTruncated: boolean };
type OptionsState = { kind: "idle" } | { kind: "loading" } | { kind: "ready"; options: Options } | { kind: "failed"; message: string };

// One line of the form. Values stay strings while the user types, and become
// numbers only when the order is sent.
type Line = { key: number; productId: string; quantity: string };

const EARLIEST_DATE = "2000-01-01"; // the same limit create_order enforces
const todayUtc = () => new Date().toISOString().slice(0, 10);

// Both of these cross the host, so check the shape before trusting it.
function readCreatedOrder(result: ToolResult): CreatedOrder | null {
  const d = result.structuredContent as Partial<CreatedOrder> | undefined;
  if (!d || typeof d.order_id !== "number" || !Array.isArray(d.lines) || typeof d.total !== "number") return null;
  return d as CreatedOrder;
}

// view_draft's answer (step 19): a draft has a status and no order_id.
function readDraft(result: ToolResult): DraftView | null {
  const d = result.structuredContent as Partial<DraftView> & { order_id?: unknown } | undefined;
  if (!d || d.order_id !== undefined || typeof d.status !== "string" || !Array.isArray(d.lines) || typeof d.total !== "number") return null;
  return d as DraftView;
}

function readSummary(result: ToolResult): SalesSummaryOutput | null {
  const d = result.structuredContent as Partial<SalesSummaryOutput> | undefined;
  if (!d || !Array.isArray(d.groups)) return null;
  return d as SalesSummaryOutput;
}

// get_sales_summary already lists customers and products with their ids, so
// the form reuses it instead of needing a tool of its own.
function toOptions(summary: SalesSummaryOutput, kind: "customer" | "product"): Option[] {
  const out: Option[] = [];
  for (const g of summary.groups) {
    const id = g[`${kind}_id`];
    const name = g[kind];
    if (typeof id !== "number" || typeof name !== "string") continue;
    const where = kind === "customer" ? g.city : null;
    // Step 16: names are record text; plain() drops hidden and reordering characters.
    out.push({ id, label: typeof where === "string" && where ? `${plain(name)}, ${plain(where)}` : plain(name) });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

// What the model tried to send, turned back into form fields, so after a
// refused call the user can fix it instead of starting over.
function linesFromInput(args: Record<string, unknown> | undefined, nextKey: () => number): Line[] {
  const items = args?.items;
  if (!Array.isArray(items)) return [{ key: nextKey(), productId: "", quantity: "1" }];
  const lines = items.flatMap((i): Line[] => {
    const item = i as { product_id?: unknown; quantity?: unknown };
    return typeof item.product_id === "number" && typeof item.quantity === "number"
      ? [{ key: nextKey(), productId: String(item.product_id), quantity: String(item.quantity) }]
      : [];
  });
  return lines.length > 0 ? lines : [{ key: nextKey(), productId: "", quantity: "1" }];
}

// ---- The widget -------------------------------------------------------------

export function OrderForm() {
  const { app, connectError, input, result, cancelled, hostContext } = useStockroomApp("Stockroom order form");
  const locale = hostContext?.locale;

  const keyCounter = useRef(0);
  const nextKey = useCallback(() => ++keyCounter.current, []);

  // What is on screen: the receipt of the last saved order, or the form.
  const [created, setCreated] = useState<CreatedOrder | null>(null);
  // view_draft: the draft order, shown read-only until it is submitted.
  const [draft, setDraft] = useState<DraftView | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  // Why the model's own call failed, shown above the prefilled form.
  const [refusal, setRefusal] = useState<string | null>(null);

  // The form's fields.
  const [customerId, setCustomerId] = useState("");
  const [orderDate, setOrderDate] = useState("");
  const [lines, setLines] = useState<Line[]>(() => [{ key: 0, productId: "", quantity: "1" }]);

  const [optionsState, setOptionsState] = useState<OptionsState>({ kind: "idle" });
  const [attempted, setAttempted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The ref closes the gap between a click and the next render: a double click
  // can't send create_order twice, and create_order is not safe to repeat (a
  // second call records a second order).
  const savingRef = useRef(false);

  const canRunTools = Boolean(app?.getHostCapabilities()?.serverTools);

  // The model's own create_order call finished: show its receipt, or, if the
  // server refused it, the reason and a form already filled in with the model's
  // attempt.
  useEffect(() => {
    if (!result) return;
    const shownDraft = result.isError ? null : readDraft(result);
    if (shownDraft) {
      setDraft(shownDraft);
      return;
    }
    const order = result.isError ? null : readCreatedOrder(result);
    if (order) {
      setCreated(order);
      setFormOpen(false);
      setRefusal(null);
      return;
    }
    setRefusal(textOf(result) || "The order wasn't saved.");
    const args = input?.arguments;
    if (typeof args?.customer_id === "number") setCustomerId(String(args.customer_id));
    if (typeof args?.order_date === "string") setOrderDate(args.order_date);
    setLines(linesFromInput(args, nextKey));
    setFormOpen(true);
  }, [result, input, nextKey]);

  // Customers and products for the drop-downs, fetched once the form opens.
  // Both are get_sales_summary calls made through the host, like any tool call
  // the widget makes.
  const loadOptions = useCallback(async () => {
    if (!app) return;
    setOptionsState({ kind: "loading" });
    try {
      const [customerRes, productRes] = await Promise.all([
        app.callServerTool({ name: "get_sales_summary", arguments: { group_by: "customer", limit: 24 } }),
        app.callServerTool({ name: "get_sales_summary", arguments: { group_by: "product", limit: 24 } }),
      ]);
      const customers = customerRes.isError ? null : readSummary(customerRes);
      const products = productRes.isError ? null : readSummary(productRes);
      if (!customers || !products) {
        setOptionsState({ kind: "failed", message: textOf(customerRes.isError ? customerRes : productRes) || "The customers and products couldn't be loaded." });
        return;
      }
      setOptionsState({
        kind: "ready",
        options: {
          customers: toOptions(customers, "customer"),
          products: toOptions(products, "product"),
          customersTruncated: customers.truncated,
          productsTruncated: products.truncated,
        },
      });
    } catch (err) {
      setOptionsState({ kind: "failed", message: err instanceof Error ? err.message : "The customers and products couldn't be loaded." });
    }
  }, [app]);

  useEffect(() => {
    if (formOpen && canRunTools && optionsState.kind === "idle") void loadOptions();
  }, [formOpen, canRunTools, optionsState.kind, loadOptions]);

  // ---- Validation: the same rules create_order enforces, so most mistakes are
  // caught before a round trip. The server still checks everything again.
  const problem = useMemo((): string | null => {
    if (customerId === "") return "Choose a customer.";
    if (orderDate !== "" && (orderDate > todayUtc() || orderDate < EARLIEST_DATE)) {
      return orderDate > todayUtc() ? "The order date can't be in the future." : `The order date can't be before ${EARLIEST_DATE}.`;
    }
    const seen = new Set<string>();
    for (const [i, line] of lines.entries()) {
      const n = i + 1;
      if (line.productId === "") return `Choose a product on line ${n}.`;
      if (seen.has(line.productId)) return "Each product can be on one line only. Add the quantities together.";
      seen.add(line.productId);
      const q = Number(line.quantity);
      if (!Number.isInteger(q) || q < 1 || q > MAX_QUANTITY) return `Quantity on line ${n} must be a whole number from 1 to ${MAX_QUANTITY}.`;
    }
    return null;
  }, [customerId, orderDate, lines]);

  // ---- Actions ----------------------------------------------------------------

  function openBlankForm() {
    setCustomerId("");
    setOrderDate("");
    setLines([{ key: nextKey(), productId: "", quantity: "1" }]);
    setRefusal(null);
    setSubmitError(null);
    setAttempted(false);
    setFormOpen(true);
  }

  function updateLine(key: number, patch: Partial<Line>) {
    setLines((current) => current.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  // THE CALL BACK THROUGH THE HOST. The widget has no network of its own (its
  // content security policy blocks every request), so it asks the host to run
  // the tool. The host forwards the call to this server with the signed-in
  // user's own token, so the server works out the company exactly as it does
  // for the model's calls: no company ID is sent from here, and none could be
  // trusted if it were.
  async function submit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    if (!app || problem || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSubmitError(null);
    try {
      const args: Record<string, unknown> = {
        customer_id: Number(customerId),
        items: lines.map((l) => ({ product_id: Number(l.productId), quantity: Number(l.quantity) })),
      };
      if (orderDate !== "") args.order_date = orderDate;

      const res = await app.callServerTool({ name: "create_order", arguments: args });
      if (res.isError) {
        // The server's own words say what to change ("Nothing was saved: ...").
        setSubmitError(textOf(res) || "The order wasn't saved.");
        return;
      }
      const order = readCreatedOrder(res);
      if (!order) {
        setSubmitError("The server answered, but the reply wasn't an order. Check your orders before trying again.");
        return;
      }
      setCreated(order);
      setFormOpen(false);
      setRefusal(null);
      setAttempted(false);
      // Tell the model, quietly, so it doesn't record the order a second time
      // when the user says "thanks, now do the same for Karachi".
      // Step 16: the customer name is record text, so it goes to the model JSON-quoted, as data.
      if (app.getHostCapabilities()?.updateModelContext) {
        void app
          .updateModelContext({
            content: [{ type: "text", text: `The user recorded order #${order.order_id} for customer ${JSON.stringify(plain(order.customer))} (total ${order.total.toFixed(2)}) with the order form. It is saved; don't record it again.` }],
          })
          .catch(() => undefined);
      }
    } catch (err) {
      // Timeout or a dropped connection: the order may or may not be saved, and
      // create_order isn't safe to repeat, so don't offer a blind retry.
      setSubmitError(
        `${err instanceof Error ? err.message : "The call failed."} The order may or may not have been saved. Check your orders before trying again.`,
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  // ---- What to show -------------------------------------------------------------

  if (connectError) return <Notice kind="error">This form couldn't connect to the chat. Ask the assistant to record the order instead.</Notice>;
  if (cancelled && !created && !formOpen) return <Notice kind="note">The order was stopped before it finished.</Notice>;
  if (draft && !formOpen && !created) return <DraftPanel draft={draft} locale={locale} />;
  if (!result && !formOpen && !created) return <Notice kind="loading">{input ? "Saving order…" : "Waiting for the order…"}</Notice>;

  if (formOpen) {
    const ready = optionsState.kind === "ready" ? optionsState.options : null;
    const chosen = new Set(lines.map((l) => l.productId));
    return (
      <Panel title="New order">
        <form onSubmit={submit} noValidate aria-label="New order">
          {refusal && (
            <FormAlert>
              <p>{refusal}</p>
            </FormAlert>
          )}

          {!canRunTools ? (
            <Notice kind="error" inline>
              This AI app can't run tools from a page, so the form can't save. Ask the assistant to record the order instead.
            </Notice>
          ) : optionsState.kind === "failed" ? (
            <FormAlert>
              <p>{optionsState.message}</p>
              <button type="button" className="sr-button" onClick={() => void loadOptions()}>
                Try again
              </button>
            </FormAlert>
          ) : !ready ? (
            <Notice kind="loading" inline>
              Loading customers and products…
            </Notice>
          ) : (
            <>
              <Field label="Customer" htmlFor="of-customer" help={ready.customersTruncated ? "Showing the 24 customers with the most revenue." : undefined}>
                <select id="of-customer" value={customerId} onChange={(e) => setCustomerId(e.target.value)} disabled={saving}>
                  <option value="">Choose a customer</option>
                  {/* A customer the model named that isn't in the top-24 list still shows. */}
                  {customerId !== "" && !ready.customers.some((c) => String(c.id) === customerId) && <option value={customerId}>Customer {customerId}</option>}
                  {ready.customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Order date" htmlFor="of-date" help="Leave empty for today.">
                <input id="of-date" className="of-date" type="date" value={orderDate} min={EARLIEST_DATE} max={todayUtc()} onChange={(e) => setOrderDate(e.target.value)} disabled={saving} />
              </Field>

              <FieldGroup legend="Products" disabled={saving}>
                {lines.map((line, i) => (
                  <div className="of-line" key={line.key}>
                    <select aria-label={`Product, line ${i + 1}`} value={line.productId} onChange={(e) => updateLine(line.key, { productId: e.target.value })}>
                      <option value="">Choose a product</option>
                      {line.productId !== "" && !ready.products.some((p) => String(p.id) === line.productId) && <option value={line.productId}>Product {line.productId}</option>}
                      {ready.products.map((p) => (
                        // A product already on another line can't be picked twice.
                        <option key={p.id} value={p.id} disabled={chosen.has(String(p.id)) && line.productId !== String(p.id)}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={`Quantity, line ${i + 1}`}
                      className="of-qty"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={MAX_QUANTITY}
                      step={1}
                      value={line.quantity}
                      onChange={(e) => updateLine(line.key, { quantity: e.target.value })}
                    />
                    <button type="button" className="sr-button" onClick={() => setLines((c) => c.filter((l) => l.key !== line.key))} disabled={lines.length === 1}>
                      Remove
                    </button>
                  </div>
                ))}
                {ready.productsTruncated && <Help>Showing the 24 products with the most revenue.</Help>}
                <button
                  type="button"
                  className="sr-button of-add"
                  onClick={() => setLines((c) => [...c, { key: nextKey(), productId: "", quantity: "1" }])}
                  disabled={lines.length >= MAX_LINES}
                >
                  Add a product
                </button>
                <Help>Each line is charged the product's current catalog price when you save.</Help>
              </FieldGroup>

              {attempted && problem && (
                <FormAlert>
                  <p>{problem}</p>
                </FormAlert>
              )}
              {submitError && (
                <FormAlert>
                  <p>{submitError}</p>
                </FormAlert>
              )}

              <FormActions>
                <button type="submit" className="sr-button sr-button--solid" disabled={saving}>
                  {saving ? "Saving…" : "Save order"}
                </button>
                {created && (
                  <button type="button" className="sr-button" onClick={() => setFormOpen(false)} disabled={saving}>
                    Cancel
                  </button>
                )}
              </FormActions>
            </>
          )}
        </form>
      </Panel>
    );
  }

  // The render before the effect above has read the model's result.
  if (!created) return <Notice kind="loading">Loading…</Notice>;

  // The receipt of the last saved order.
  const order = created;
  const columns: Column<CreatedOrder["lines"][number]>[] = [
    { key: "product", header: "Product", rowHeader: true, cell: (l) => plain(l.product) },
    { key: "qty", header: "Qty", align: "end", cell: (l) => l.quantity },
    { key: "price", header: "Price", align: "end", cell: (l) => formatAmount(l.unit_price, locale) },
    { key: "total", header: "Total", align: "end", cell: (l) => formatAmount(l.line_total, locale) },
  ];
  return (
    <Panel
      title={`Order #${order.order_id} saved`}
      scope={`${plain(order.customer)}, ${plain(order.city)} on ${formatDate(order.order_date, locale)}`}
      footer={
        canRunTools ? (
          <button type="button" className="sr-button" onClick={openBlankForm}>
            Record another order
          </button>
        ) : undefined
      }
    >
      <DataTable
        columns={columns}
        rows={order.lines}
        rowKey={(l) => l.product_id}
        caption={`Lines on order ${order.order_id}`}
        foot={{ label: "Order total", value: formatAmount(order.total, locale) }}
      />
    </Panel>
  );
}

// A draft order (view_draft): read-only. It is saved only when the user asks
// the assistant to submit it (submit_draft), so the page offers no save button
// of its own.
function DraftPanel({ draft, locale }: { draft: DraftView; locale: string | undefined }) {
  if (draft.status === "empty" || draft.lines.length === 0) {
    return <Notice kind="empty">The draft order is empty. Ask the assistant to add products to it.</Notice>;
  }
  type DraftLine = DraftView["lines"][number];
  const columns: Column<DraftLine>[] = [
    { key: "product", header: "Product", rowHeader: true, cell: (l) => plain(l.product) },
    { key: "qty", header: "Qty", align: "end", cell: (l) => l.quantity },
    { key: "price", header: "Price today", align: "end", cell: (l) => formatAmount(l.unit_price, locale) },
    { key: "total", header: "Total", align: "end", cell: (l) => formatAmount(l.line_total, locale) },
  ];
  return (
    <Panel
      title="Draft order, not saved yet"
      scope={draft.customer ? `${plain(draft.customer.name)}, ${plain(draft.customer.city)}` : "No customer chosen yet"}
      footer={
        <span>
          {draft.status === "unfinished_submit"
            ? "A submit didn't finish. Ask the assistant to submit the draft again; it can't record the order twice."
            : "Prices are today's catalog prices. Ask the assistant to submit the draft to save it as an order."}
        </span>
      }
    >
      <DataTable
        columns={columns}
        rows={draft.lines}
        rowKey={(l) => l.product_id}
        caption="Lines on the draft order"
        foot={{ label: "Estimated total", value: formatAmount(draft.total, locale) }}
      />
    </Panel>
  );
}
