# Observability: where to look when something breaks

This server leaves three kinds of evidence. Start from the symptom below, then use the matching tool.

| Evidence | What it tells you | Where it is | How long it is kept |
| --- | --- | --- | --- |
| **Log lines** (Workers Logs) | One JSON line per tool call, plus our error lines | Cloudflare dashboard → **Workers & Pages** → `learn-mcp-step-19` → **Observability** → **Events** | Days, per your plan |
| **Traces** | Where the time went inside one request: the tool, each database transaction, queue sends, Workflow calls, plus Cloudflare's own spans (KV, D1, Durable Objects, fetch) | Same page → **Traces** | Days, per your plan |
| **Audit rows** | Who called which tool, when, and the outcome, per company | Neon, table `audit_log` on the `step-19` branch | Until you delete them |

Logs and traces are stored for every request (`cloudflare.config.ts`, `observability`, sampling rate `1`). At real traffic, lower `headSamplingRate`, for example to `0.1`, to keep one request in ten. Audit rows are never sampled.

## The tool-call log line

`src/observability.ts` (`toolCallLogLine`) builds it, and `src/audit.ts` writes it after every call:

```json
{"audit":true,"event":"tool_call","tool":"create_order","org_id":"…","actor":"…","actor_type":"user",
 "outcome":"refused","code":"rate_limited","error_type":null,"arg_keys":["customer_id","items"],
 "request_id":"…","duration_ms":42}
```

- `outcome` is the result: `ok`, `input_required` (waiting for a confirmation), `refused` (a clear, recoverable no) or `error` (something broke).
- `code` says why, for example `forbidden`, `rate_limited`, `confirmation`, `unavailable` or `exception`.
- `error_type` is only set when the tool threw: the error's class, plus the Postgres SQLSTATE when there is one (`Error:23505`, a duplicate key).
- `actor` is the user's ID, never their email or name. `arg_keys` are the argument names, never their values.

**Never logged:** argument values, emails, names, CSV text, confirmation words or tokens, OAuth tokens, connection strings, secrets, or error messages (a message can quote a value). Database errors go out as `sqlstate`, `table` and `constraint` only (`safeDbErrorFields` in `src/tools/errors.ts`). `test/unit/observability.test.ts` checks this.

## Our spans

Each span carries IDs and counts only.

| Span | Wraps | Attributes |
| --- | --- | --- |
| `tool <name>` | The whole tool call, rate limit and audit included (`src/server.ts`) | `mcp.tool` |
| `db.transaction` | One Neon transaction, from `BEGIN` to `COMMIT` or `ROLLBACK` (`src/db/tenant.ts`) | `db.system`, `db.binding` (which database tier), `stockroom.org_id` |
| `queue.send` | Sending a batch to a queue | `queue.name`, `queue.messages` |
| `queue.consume` | One batch handed to our consumer (`src/index.ts`) | `queue.name`, `queue.messages` |
| `workflow.create`, `workflow.send_event`, `workflow.status` | Starting a sales report, sending it the approval, reading its status | `workflow.name`, `workflow.instance_id`, `workflow.event` |

A span that failed is marked as an error with the error's type.

## Where to look, by symptom

**A user says a tool "didn't work".**
1. In **Events**, filter `event = tool_call` and `tool = <the tool>`, and narrow the time.
2. Read `outcome` and `code`. `refused` is the server saying no on purpose, and the model got a sentence explaining why. `error` with `code = exception` is a bug: note the `request_id`.
3. Open that call in **Traces** (the `tool <name>` span at the same time). Log lines written inside a span are attached to it, so the `sales_db_error`, `draft_error` or `rate_limit_error` line that explains the failure sits under the tool that wrote it, with its `sqlstate`. The `request_id` matches the call's row in `audit_log`.

**A tool is slow.**
1. In **Traces**, filter on the tool span, for example `tool get_sales_summary`, and sort by duration.
2. Open the slowest. If most of the time is in `db.transaction`, the query or Neon is slow: check Neon's **Monitoring** page, and remember a cold compute adds a few seconds to the first query. If the time is before the first `db.transaction`, look at the rate-limit Durable Object span and the token check.

**A bulk import or event never arrived.**
1. Find the `bulk_import_orders` call (`event = tool_call`) and check a `queue.send` span follows it in its trace.
2. Look at `queue.consume` traces for the same queue. No consume means delivery is waiting or the consumer is failing.
3. In the dashboard, **Queues** → the dead-letter queue (`…-dlq`): messages there failed every retry. Ask `get_import_status` for the job's own record.

**A sales report is stuck.**
1. `get_report_status` with the run ID (or the task panel) gives the Workflow's status.
2. In the dashboard, **Workflows** → `learn-mcp-step-19-sales-report` → the instance shows each step, its retries and errors.
3. If approval was sent but nothing moved, search Traces for `workflow.send_event` with that `workflow.instance_id`.

**Someone asks "who did this?"**
Query the audit table, not the logs: it is kept per company under row-level security and is never sampled.
Row-level security is forced on this table, so name the company first, in the same session (Neon's SQL Editor runs each query in its own session, so select both and run them together):
```sql
SELECT set_config('app.tenant_id', '<org id>', false);
SELECT at, actor, tool, outcome, code, request_id
FROM audit_log WHERE tool = 'approve_report' ORDER BY at DESC LIMIT 20;
```

**A cross-tenant worry.**
Every log line and `db.transaction` span carries the company (`org_id`). Filter on one company and check that only its users appear as `actor`. The cross-tenant tests (`test/two-users.test.ts`) are the proof; the logs are how you look at a live case.

## Watching live

To see lines as they arrive, ask Claude to tail the Worker's logs with the Cloudflare CLI while you use the connector. Claude runs the command and you approve it.

## Official docs

- [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/): turning logs on, and querying them by field.
- [Traces](https://developers.cloudflare.com/workers/observability/traces/): what Cloudflare traces by itself, and sampling.
- [Custom spans](https://developers.cloudflare.com/workers/observability/traces/custom-spans/): the `tracing.enterSpan` API that `src/observability.ts` uses.
