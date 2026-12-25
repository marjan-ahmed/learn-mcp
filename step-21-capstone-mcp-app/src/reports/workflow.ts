import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { safeDbErrorFields } from "../tools/errors";
import { APPROVAL_EVENT, ApprovalSchema, SalesReportParamsSchema, type Approval, type SalesReportParams } from "./params";
import { expireApproval, markStopped, PAGE_SIZE, publishReport, readPage, saveReport, startRun, StopRun } from "./steps";
import type { Totals } from "./totals";

// generate_sales_report: one year of a company's sales, built as saved steps.
//
//   start-run     who is asking, and where the pages will stop
//   read-page-1…  the totals of 300 orders each
//   save-report   add the pages together, write the report to Neon
//   wait-for-approval  sleep until an admin approves (7 days at most)
//   publish       check the rights again, then mark it published
//
// Durable execution: after a crash or a redeploy, run() starts again from the
// top, but a step that already finished returns its saved result without
// running. So nothing may be remembered outside a step's return value, step
// names must be the same on every replay, and each step must be safe to repeat
// (src/reports/steps.ts says why each one is).

// A step that fails (a sleeping Neon compute, a dropped connection) is tried 5
// more times: after 5 s, 10 s, 20 s, 40 s and 80 s.
const RETRY: WorkflowStepConfig = { retries: { limit: 5, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" };

// A StopRun would fail the same way every time, so tell Workflows not to retry.
// The status travels in the error's name, because only name and message survive.
async function once<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof StopRun) throw new NonRetryableError(err.message, `StopRun:${err.status}`);
    throw err;
  }
}

// Long enough for an admin to get to it after a weekend or a short leave, short
// enough that nobody publishes last month's numbers by surprise.
const APPROVAL_TIMEOUT = "7 days";

// The Workflow's body, apart from the class so the tests can run it with a
// step object of their own (for example, one that runs every step twice).
export async function runSalesReport(payload: unknown, step: WorkflowStep, pageSize = PAGE_SIZE): Promise<{ reportId: string }> {
  const parsed = SalesReportParamsSchema.safeParse(payload);
  if (!parsed.success) throw new NonRetryableError("The report was started with parameters that don't make sense.");
  const params: SalesReportParams = parsed.data;

  try {
    const { maxOrderId } = await step.do("start-run", RETRY, () => once(() => startRun(params)));

    const pages: Totals[] = [];
    let after = 0;
    for (let pageNo = 1; ; pageNo++) {
      const page = await step.do(`read-page-${pageNo}`, RETRY, () => readPage(params, pageNo, after, maxOrderId, pageSize));
      pages.push(page.totals);
      after = page.lastOrderId;
      if (page.orders < pageSize) break;
    }

    await step.do("save-report", RETRY, async () => saveReport(params, pages));

    // The instance stops here. No CPU is used and nothing is held in memory
    // until approve_report sends the event or the timeout passes.
    let approval: Approval;
    try {
      const event = await step.waitForEvent<Approval>("wait-for-approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      approval = ApprovalSchema.parse(event.payload);
    } catch {
      // waitForEvent throws when the time runs out.
      await step.do("approval-expired", RETRY, () => expireApproval(params));
      return { reportId: params.reportId };
    }
    await step.do("publish", RETRY, () => once(() => publishReport(params, approval.approverId)));
    return { reportId: params.reportId };
  } catch (err) {
    // Out of retries, or told to stop: say so on the report, then let the
    // instance end as errored. The raw database error stays in the logs.
    const error = err as Error;
    const stop = /^StopRun:(refused|failed)$/.exec(error.name);
    console.error(JSON.stringify({ event: "report_stopped", reportId: params.reportId, ...safeDbErrorFields(err) }));
    await step.do("mark-failed", RETRY, () =>
      markStopped(
        params,
        stop ? (stop[1] as "refused" | "failed") : "failed",
        stop ? error.message : "The report could not be finished because the sales database did not answer. Start it again.",
      ),
    );
    throw err;
  }
}

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, SalesReportParams> {
  async run(event: Readonly<WorkflowEvent<SalesReportParams>>, step: WorkflowStep): Promise<{ reportId: string }> {
    return runSalesReport(event.payload, step);
  }
}
