import { useCallback, useEffect, useMemo, useState } from "react";
import { formatAmount, formatCount } from "../shared/format";
import { plain } from "../shared/untrusted";
import { structuredOrThrow, textOf } from "../shared/tool-result";
import { useStockroomApp } from "../shared/use-stockroom-app";

// Shows a sales report run: the steps as they happen, then the finished report.
//
// It follows the run the way every client can: it asks get_report_status (the
// step 13 tool) on a timer. That works whether the model's own call came back
// as a task (the handle IS the run ID) or as a plain run_id, and whatever the
// host does with tasks. The widget never holds a token or a company ID: each
// call goes through the host, signed in as the user.

type Status = "queued" | "running" | "ready" | "awaiting_approval" | "published" | "refused" | "failed" | "cancelled";
type Report = {
  run_id: string;
  year: number;
  status: Status;
  finished: boolean;
  current_step: string | null;
  error: string | null;
  summary: {
    totals: { orders: number; units: number; revenue: number };
    best_month: { month: string; orders: number; revenue: number } | null;
    top_products: { product: string; units: number; revenue: number }[];
    top_customers: { customer: string; orders: number; revenue: number }[];
  } | null;
};

const isReport = (d: unknown): d is Report => typeof d === "object" && d !== null && typeof (d as Report).run_id === "string" && typeof (d as Report).status === "string";

// The run's ID is the task handle (taskId) or the run_id the fallback returns.
function runIdOf(structured: unknown, raw: unknown): string | null {
  const s = structured as { run_id?: unknown } | undefined;
  if (typeof s?.run_id === "string") return s.run_id;
  const t = raw as { taskId?: unknown } | undefined;
  return typeof t?.taskId === "string" ? t.taskId : null;
}

const LABEL: Record<Status, string> = {
  queued: "Waiting to start",
  running: "Building the report",
  ready: "Built, not published",
  awaiting_approval: "Built, waiting for an admin to approve",
  published: "Published",
  refused: "Stopped",
  failed: "Failed",
  cancelled: "Cancelled",
};

// Publishing can't be undone, so the first approve_report call changes
// nothing: it answers with a one-time code (src/confirm.ts, step 16). The panel
// keeps the code and asks the admin to type PUBLISH themselves.
const CODE = /confirmation_token="([A-Z0-9-]+)"/;

// Poll quickly while it works, slowly while it waits for a person.
const pollMs = (s: Status) => (s === "queued" || s === "running" ? 4_000 : 12_000);

export function TaskStatus() {
  const { app, connectError, input, result, cancelled, hostContext } = useStockroomApp("Stockroom report progress");
  const locale = hostContext?.locale;
  const [report, setReport] = useState<Report | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [approving, setApproving] = useState<"idle" | "sending" | "sent">("idle");
  const [code, setCode] = useState<string | null>(null);
  const [word, setWord] = useState("");

  const runId = useMemo(() => (result ? runIdOf(result.structuredContent, result) : null), [result]);

  const refresh = useCallback(async () => {
    if (!app || !runId) return null;
    try {
      const res = await app.callServerTool({ name: "get_report_status", arguments: { run_id: runId } });
      const next = structuredOrThrow(res, isReport, "The report's status couldn't be read.");
      setReport(next);
      setProblem(null);
      return next;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "The report's status couldn't be read.");
      return null;
    }
  }, [app, runId]);

  // Ask now, then again after each wait, until the run is over.
  useEffect(() => {
    if (!app || !runId) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      const next = await refresh();
      if (stopped) return;
      const over = next && ["published", "ready", "refused", "failed", "cancelled"].includes(next.status);
      if (!over) timer = setTimeout(tick, next ? pollMs(next.status) : 12_000);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [app, runId, refresh]);

  async function approve() {
    if (!app || !runId) return;
    setApproving("sending");
    try {
      const args = code ? { run_id: runId, confirmation_token: code, confirm_text: word } : { run_id: runId };
      const res = await app.callServerTool({ name: "approve_report", arguments: args });
      const asked = res.isError ? CODE.exec(textOf(res))?.[1] : undefined;
      if (asked && !code) {
        setCode(asked);
        setProblem(null);
        setApproving("idle");
        return;
      }
      if (res.isError) throw new Error(textOf(res) || "The approval wasn't sent.");
      setCode(null);
      setApproving("sent");
      void refresh();
    } catch (err) {
      // A refused code is spent: the next click asks for a new one.
      setCode(null);
      setWord("");
      setApproving("idle");
      setProblem(err instanceof Error ? err.message : "The approval wasn't sent.");
    }
  }

  if (connectError) return <p className="ts-note ts-note--error">This panel couldn't connect to the chat. Ask for the report's status in the chat instead.</p>;
  if (cancelled) return <p className="ts-note">The report request was stopped before it started.</p>;
  if (!result) return <p className="ts-note" role="status">Starting the report…</p>;
  if (result.isError) return <p className="ts-note ts-note--error" role="alert">{textOf(result) || "The report couldn't be started."}</p>;
  if (!runId) return <p className="ts-note ts-note--error">No report was started. The reply in the chat says why.</p>;
  if (!report) return <p className="ts-note" role="status">{problem ?? "Checking the report…"}</p>;

  const year = report.year || (input?.arguments as { year?: number } | undefined)?.year;
  const steps = ["start-run", "reading orders", "save-report", "wait-for-approval", "publish"] as const;
  const at = report.status === "published" ? 5 : report.status === "awaiting_approval" ? 3 : report.current_step === "save-report" ? 2 : report.status === "running" ? 1 : 0;
  const ended = ["refused", "failed", "cancelled"].includes(report.status);
  const s = report.summary;

  return (
    <section className="ts" aria-labelledby="ts-title">
      <h2 id="ts-title" className="ts-title">
        {year ? `${year} sales report` : "Sales report"}
        <span className={`ts-badge ts-badge--${ended ? "bad" : report.status === "published" ? "ok" : "work"}`}>{LABEL[report.status]}</span>
      </h2>

      {!report.finished || report.status === "awaiting_approval" ? (
        <ol className="ts-steps" aria-label="Progress">
          {steps.map((name, i) => (
            <li key={name} className={i < at ? "done" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}>
              {name}
            </li>
          ))}
        </ol>
      ) : null}
      {report.current_step && !report.finished ? <p className="ts-note">Now: {report.current_step}</p> : null}
      {report.error ? <p className="ts-note ts-note--error">{report.error}</p> : null}
      {problem ? <p className="ts-note ts-note--error" role="alert">{problem}</p> : null}

      {s ? (
        <>
          <dl className="ts-totals">
            <div><dt>Orders</dt><dd>{formatCount(s.totals.orders, locale)}</dd></div>
            <div><dt>Units</dt><dd>{formatCount(s.totals.units, locale)}</dd></div>
            <div><dt>Revenue</dt><dd>{formatAmount(s.totals.revenue, locale)}</dd></div>
            {s.best_month ? <div><dt>Best month</dt><dd>{s.best_month.month}</dd></div> : null}
          </dl>
          <div className="ts-lists">
            <div>
              <h3>Top products</h3>
              <ol>{s.top_products.map((p) => <li key={p.product}><span>{plain(p.product)}</span><span>{formatAmount(p.revenue, locale)}</span></li>)}</ol>
            </div>
            <div>
              <h3>Top customers</h3>
              <ol>{s.top_customers.map((c) => <li key={c.customer}><span>{plain(c.customer)}</span><span>{formatAmount(c.revenue, locale)}</span></li>)}</ol>
            </div>
          </div>
        </>
      ) : null}

      {report.status === "awaiting_approval" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void approve();
          }}
        >
          {code ? (
            <p>
              <label>
                Publishing can't be undone. Type PUBLISH to confirm:{" "}
                <input className="ts-input" value={word} onChange={(e) => setWord(e.target.value)} autoComplete="off" autoFocus />
              </label>
            </p>
          ) : null}
          <button type="submit" className="ts-button" disabled={approving !== "idle" || (code !== null && word.trim() === "")}>
            {approving === "sent" ? "Approval sent" : approving === "sending" ? "Sending…" : code ? "Publish" : "Approve and publish"}
          </button>
          <span className="ts-note"> Only a company admin can approve.</span>
        </form>
      ) : null}
    </section>
  );
}
