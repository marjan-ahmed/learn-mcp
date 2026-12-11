# Step 13: Cloudflare Workflows

Live server: https://learn-mcp-step-13.marjan-ahmed.workers.dev/mcp

## generate_sales_report

Code: `src/reports/` (`workflow.ts` is the order of steps, `steps.ts` the database work). Table: `db/neon/0016_reports.sql`. Declared in `cloudflare.config.ts` as `exports.workflow` and `bindings.workflow` (`SALES_REPORT`).

### Why each step is safe to retry (idempotent)

A step is retried when Workflows never saved its result, even if the database already committed.

| Step | What it does | Why running it twice is harmless |
|---|---|---|
| `start-run` | Re-checks membership, marks the run running, records the highest order number | It only sets values, and `COALESCE` keeps the first highest order number, so a retry pages over the same orders |
| `read-page-N` | Totals the next 300 orders of the year | It reads a fixed range (after the previous page, up to the recorded number) and writes only a progress label |
| `save-report` | Adds the pages up and writes the report | It updates the one row for this run, never inserts, and the numbers come only from the saved page results |
| `mark-failed` | Records why a run stopped | It sets the same values, and only on a run that is still queued or running |

Money is added in whole cents, so the paged totals match one big query exactly.

### Tests

`test/sales-report.test.ts`: paged totals match one query; every step run twice gives the same report; a removed user is refused; another company's report ID is refused; one real Workflow instance completes.

## Tools

| Tool | What it does | Annotations |
|---|---|---|
| `start_sales_report(year)` | Saves the report row, creates the instance (same ID), returns `run_id` at once. Returns your own still-running run instead of a second one | write, not destructive, not idempotent, closed world |
| `get_report_status(run_id)` | Status, current step, error, and a short summary once built | read-only, idempotent, closed world |

The params are the step 7 tenant envelope from the verified token plus the year. Any member of a company can see its runs; another company's `run_id` reads exactly like a made-up one (`test/sales-report-tools.test.ts`).

## Approval and publish

After `save-report` the status is `awaiting_approval` and the run waits at `step.waitForEvent("wait-for-approval", { type: "report-approval", timeout: "7 days" })`. `approve_report(run_id)` (admins only; an admin may approve their own) sends the event. It does not publish by itself.

While it waits the instance hibernates: no CPU, nothing in memory, it does not count against the concurrent-instance limit (100 on the free plan), and it survives a redeploy.

| What happens | Result |
|---|---|
| Admin approves, both people still have their rights | `published`, with `approved_by` |
| Approver demoted or removed before `publish` runs | `refused`, with the reason |
| Starter removed before `publish` runs | `refused`, with the reason |
| Nobody approves in 7 days | `ready`: readable, not published |

`publish` is safe to retry: an already published report is left as it is.

## Deploy and test by hand

Deployed 11 Dec 2026, version `9e67f5c1-cef8-4c13-bd4e-94c73b5c3235`, on the "marjan ahmed" Cloudflare account. Watch runs: dashboard, Workers & Pages, Workflows, `learn-mcp-step-13-sales-report`.

Retry drill (Neon SQL editor, project `learn-mcp`, branch `step-13`, database `stockroom`):

1. `REVOKE SELECT ON order_items FROM stockroom_app;`
2. Start a report. `read-page-1` fails and is retried after 5, 10, 20, 40 and 80 s.
3. Within two minutes: `GRANT SELECT ON order_items TO stockroom_app;`
4. The next attempt succeeds and the run carries on.

Automated: `test/sales-report.test.ts` ("retries a failed step in the real engine").

## Practice questions

Practice: 1 C, 2 B, 3 C, 4 B, 5 B, 6 B, 7 B, 8 C, 9 D, 10 D, 11 A, 12 A, 13 D, 14 A, 15 B (8/15; missed 3, 4, 7, 10, 11, 14, 15)

| Missed | Why the right answer is right | Domain | Read |
| --- | --- | --- | --- |
| 3 (A) | A tool starts long work and returns the run ID at once; a status tool checks it (`start_sales_report`, `get_report_status`) | 8.1 Tool Design and Response Shaping | [20.14](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/machines-with-no-person/) |
| 4 (D) | `step.waitForEvent` resumes as soon as the approval arrives; sleeping two days waits too long and misses a late one | 1.1 Architecture and Runtime Selection | [20.14](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/machines-with-no-person/) |
| 7 (A) | A repeated prompt belongs in a command or skill that takes the step number; CLAUDE.md would run it every session | 3.2 Claude Code Customization and Extension | [16.4](https://agentfactory.panaversity.org/building-ai-workers/skills-and-plugins/commands-and-who-may-start-them/) |
| 10 (C) | A failure should say which step, why, and what to do next; "retrying" is false once the run has stopped | 2.4 Integration Resilience | [17.3](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/errors-that-say-what-to-do-next/) |
| 11 (C) | `step.sleep` survives restarts and uses no CPU; a `setTimeout` inside a step is lost and holds the step open | 1.1 Architecture and Runtime Selection | [17.4](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/stateless-servers/) |
| 14 (B) | Saved results are matched by step name, so a name containing the time never matches and the step reruns | 4.2 Failure-Mode Diagnosis | [17.4](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/stateless-servers/) |
| 15 (D) | Put large data in Neon and return a small reference; twelve steps still save all 60 MB in the Workflow's state | 2.4 Integration Resilience | [17.4](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/stateless-servers/) |

## Reflection

- What I learned: a Cloudflare Workflow runs a long job as named steps. Each finished step is saved, so a failed step is retried without repeating the others. With `step.waitForEvent` the run can sleep until an admin approves, and the rights are checked again just before publishing.
- What was hard and how I got past it: I thought my member account had approved a report. The database showed the approval ran in that account's own company, where it is the admin. A role belongs to one company, and each connection is for one company only.
- What I will learn next on my own: how real products use Workflows for approvals and scheduled reports, and what happens to runs that are still waiting when I change the steps and redeploy.
