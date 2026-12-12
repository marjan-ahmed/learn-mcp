# Step 14: Tasks

Live server: https://learn-mcp-step-14.marjan-ahmed.workers.dev/mcp

## generate_sales_report as a task

Code: `src/tasks/index.ts` (the Tasks handlers), `src/tools/generate-sales-report.ts` (the tool), `src/reports/start.ts` (the start logic both start tools share), `widgets/task-status/` (the progress panel).

- **Task handle = Workflow instance ID = report ID.** The `reports` row is the source of truth, so any copy of the stateless Worker can answer `tasks/get`.
- **Status mapping:** queued or running → `working`; awaiting approval → `input_required` (an elicitation form, key `approve-<taskId>`); published → `completed` (the report summary as `result`); failed → `failed`; cancelled → `cancelled`.
- **Cancel:** `tasks/cancel` marks the row `cancelled` first, then terminates the Workflow instance. Migration `0017_report_cancelled.sql` adds the status.
- **Who may answer:** `tasks/update` accepts the answer only from the person who started the task, and only while that person is an admin. A removed starter's task is cancelled with a reason.
- **Fallback:** `start_sales_report` and `get_report_status` are unchanged for clients without Tasks.

The SDK (`@modelcontextprotocol/server` 2.4.0) has no server helper for the Tasks extension, so the three handlers are written with `setRequestHandler` and advertised with `registerCapabilities`.

### Deviations from the README

- **Size gate not built.** Prompt 4 asks for a confirmation when a report covers "more than a year of orders". Each report covers one calendar year, so that condition can never be true. The approval wait (step 13) is the one `input_required` gate.

## Tests

- `test/tasks.test.ts`: task handle and Workflow instance; fallback answer for clients without Tasks; another company's task ID refused on get, update and cancel; cancel terminates the Workflow; only the starter, as an admin, can answer; a task is cancelled when its starter leaves.
- `test/tenant-router.test.ts`: the enterprise company uses its own database (`stockroom_retailer`).
- Full suite: <!-- FULL_SUITE_RESULT -->


Check the current status in the [client matrix](https://modelcontextprotocol.io/extensions/client-matrix).

## Test plan

1. **Connect and sign in** in Claude, then ask "List my companies."
2. **Check the data:** ask for the monthly sales summary. Seed with `npm run db:seed -- <companyId>` if it is empty.
3. **Start:** "Generate my 2026 sales report" returns a run ID.
4. **Watch:** "How is that report going?" moves from building to awaiting approval.
5. **Approve:** press "Approve and publish" as the starter, an admin. The report publishes with its totals.
6. **Cancel:** start a second report, then ask Claude to cancel it with `tasks/cancel`. Expect `cancelled` if the host supports Tasks.
7. **Fallback:** `start_sales_report` and `get_report_status` still work.

Repeat in ChatGPT.

## Practice Questions:

Score: 13 of 15.

- 1 B ✓
- 2 D ✓
- 3 A ✓
- 4 B ✓
- 5 C ✓
- 6 B ✗ (answer A: a task ID must map to durable state any copy can read, here the Workflow run)
- 7 D ✓
- 8 C ✓
- 9 D ✓
- 10 A ✓
- 11 D ✓
- 12 C ✓
- 13 D ✗ (answer C: retrieving the result is its own step, with the same ownership check)
- 14 B ✓
- 15 B ✓

## Reflection

- **what I learned**: MCP Tasks extension where user can track the workflow create, cancel, update and get the progress of the workflow 
- **what was hard and how I got past it**: the hard part was that chatgpt was not responding as I was expecting, so I research and got to know that chatgpt doesn't support mcp task yet, so the chatgpt behaviour was not accurate
- **what I will learn next on my own**: real life scenarios to use this extension
