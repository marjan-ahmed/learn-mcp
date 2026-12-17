import { useCallback, useEffect, useMemo, useState } from "react";
import { confirmationCodeIn } from "../shared/confirmation";
import { FormActions, Notice, Panel, ReportView, StatusLabel, StepList, type ReportSummary } from "../shared/components";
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
  summary: ReportSummary | null;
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
// The code is read by shared/confirmation.ts, from a result or a thrown error.

// Poll quickly while it works, slowly while it waits for a person (an
// approval can take hours, and every poll is a call to the server).
const pollMs = (s: Status) => (s === "queued" || s === "running" ? 4_000 : 30_000);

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
      let res: Awaited<ReturnType<typeof app.callServerTool>>;
      try {
        res = await app.callServerTool({ name: "approve_report", arguments: args });
      } catch (err) {
        // A host that throws the "type PUBLISH" answer (ChatGPT): it is the
        // first step working, not a failure.
        const thrown = !code && err instanceof Error ? confirmationCodeIn(err.message) : undefined;
        if (thrown) {
          setCode(thrown);
          setProblem(null);
          setApproving("idle");
          return;
        }
        throw err;
      }
      const asked = res.isError ? confirmationCodeIn(textOf(res)) : undefined;
      if (asked && !code) {
        setCode(asked);
        setProblem(null);
        setApproving("idle");
        return;
      }
      if (res.isError) throw new Error(textOf(res) || "The approval wasn't sent.");
      // Step 19: only an answer that says the approval went (or was already
      // done) counts. A host that answers with its own confirmation form
      // (input_required) instead would otherwise read as "Approval sent" while
      // nothing was approved.
      const sent = (res.structuredContent as { status?: string } | undefined)?.status;
      if (sent !== "approval_sent" && sent !== "already_published") {
        throw new Error("This AI app asked for the confirmation in its own way, so nothing was approved here. Ask in the chat to approve the report, and type PUBLISH when it asks.");
      }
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

  if (connectError) return <Notice kind="error">This panel couldn't connect to the chat. Ask for the report's status in the chat instead.</Notice>;
  if (cancelled) return <Notice kind="note">The report request was stopped before it started.</Notice>;
  if (!result) return <Notice kind="loading">Starting the report…</Notice>;
  if (result.isError) return <Notice kind="error">{textOf(result) || "The report couldn't be started."}</Notice>;
  if (!runId) return <Notice kind="error">No report was started. The reply in the chat says why.</Notice>;
  if (!report) return <Notice kind="loading">{problem ?? "Checking the report…"}</Notice>;

  const year = report.year || (input?.arguments as { year?: number } | undefined)?.year;
  const steps = ["start-run", "reading orders", "save-report", "wait-for-approval", "publish"] as const;
  const at = report.status === "published" ? 5 : report.status === "awaiting_approval" ? 3 : report.current_step === "save-report" ? 2 : report.status === "running" ? 1 : 0;
  const ended = ["refused", "failed", "cancelled"].includes(report.status);

  return (
    <Panel
      title={year ? `${year} sales report` : "Sales report"}
      aside={<StatusLabel tone={ended ? "bad" : report.status === "published" ? "ok" : "work"}>{LABEL[report.status]}</StatusLabel>}
    >
      {!report.finished || report.status === "awaiting_approval" ? <StepList steps={steps} current={at} /> : null}
      {report.current_step && !report.finished ? <Notice kind="note" inline>Now: {report.current_step}</Notice> : null}
      {report.error ? <Notice kind="error" inline>{report.error}</Notice> : null}
      {problem ? <Notice kind="error" inline>{problem}</Notice> : null}

      {report.summary ? <ReportView summary={report.summary} locale={locale} /> : null}

      {report.status === "awaiting_approval" ? (
        <form
          className="ts-approve"
          onSubmit={(e) => {
            e.preventDefault();
            void approve();
          }}
        >
          {code ? (
            <p>
              <label>
                Publishing can't be undone. Type PUBLISH to confirm:{" "}
                <input value={word} onChange={(e) => setWord(e.target.value)} autoComplete="off" autoFocus />
              </label>
            </p>
          ) : null}
          <FormActions>
            <button type="submit" className="sr-button sr-button--solid" disabled={approving !== "idle" || (code !== null && word.trim() === "")}>
              {approving === "sent" ? "Approval sent" : approving === "sending" ? "Sending…" : code ? "Publish" : "Approve and publish"}
            </button>
            <span className="sr-help ts-who">Only a company admin can approve.</span>
          </FormActions>
        </form>
      ) : null}
    </Panel>
  );
}
