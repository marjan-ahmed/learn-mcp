# Step 17 test plan

A plan only (step 17, prompt 2). Nothing here is built yet. The test files named under "Today" came over from steps 1 to 16. I matched them by file name and a quick search, not by reading every test, so prompt 3 starts by checking each gap below.

## 1. What the server has that needs testing

| Surface | Items | Today (from steps 1 to 16) |
| --- | --- | --- |
| **Read tools (14)** | describe_schema, answer_business_question, compare_designs, list_orders, get_sales_summary, search_sales_policy, find_products, view_draft, get_import_status, get_report_status, list_company_members, list_my_companies, get_company_settings, list_recent_events | Per-tool files, `data-matrix`, `tenancy/surfaces` (cross-company) |
| **Write tools (13)** | create_order, add_to_draft, clear_draft, submit_draft, bulk_import_orders, start_sales_report, generate_sales_report (task), approve_report, add_policy_document, update_company_settings, update_company_playbook, invite_member, remove_member | `create-order`, `draft-order`, `confirm`, `write-limit`, `audit-and-limits`, `company` |
| **Resources** | 4 widget pages (`ui://` order-form, orders-table, sales-chart, task-status), plus the skill files served through `resources/read` | `widgets`, `skills` |
| **Prompts** | None. The server dropped them after step 3 and uses skills instead | `surfaces` checks that a guessed prompt name is refused |
| **Skills** | monthly-sales-review (shared), company-playbook (per company, `cacheScope: private`) | `skills`, `playbook` |
| **Widgets** | 4 React bundles: the right data in, the host theme, and a small enough payload | `widgets` (built HTML and resource metadata only) |
| **Durable Objects** | UserState (drafts, rate limits), CompanyEvents (webhook subscriptions, delivered events) | `user-state`, `draft-expiry`, `events` |
| **Queue consumers (4)** | order-imports, order-imports-dlq, events, events-dlq | `import-consumer`, `import-rows`, `event-flow` |
| **Workflow** | SalesReportWorkflow (steps, waitForEvent approval, cancel) | `sales-report`, `sales-report-tools` |
| **Tasks** | tasks/get, tasks/update, tasks/cancel over generate_sales_report | `tasks` |
| **Events** | events/list, poll, subscribe, unsubscribe; outbox relay (cron); signed webhook POST | `events`, `event-flow`, `list-recent-events` |
| **Auth** | OAuth + CIMD, scopes per tool, DCR only on localhost, SSO, removal or demotion takes effect on the next call | `auth`, `oauth-flow`, `scope`, `sso`, `tenancy/membership` |
| **Isolation** | Between companies (RLS, router, keys) and between users in one company (drafts, rate limits, own imports) | `tenancy/*`, `rls-gaps`, `data-matrix`, `query-scope` |
| **Security (step 16)** | Sealed confirmations, injection, redaction, no secrets in output, service identity | `confirm`, `injection`, `security`, `no-secrets`, `service-identity`, `risks` |

**Gaps to close in prompt 3:**
1. **Two users in the same company, over MCP.** Most isolation tests compare two *companies*. I need one file where a member and an admin of the *same* company each call the per-user tools (drafts, rate limits, `get_import_status` on the other's import, `get_report_status`) and must not see each other's state. Roles too: a member calling each admin-only tool is refused.
2. **One MCP round trip per tool.** A table-driven test that calls all 27 tools through `/mcp` with valid arguments and checks four things: `structuredContent` matches the output schema, the text summary is short, the error shape when a tool fails, and the widget a tool names (`_meta.ui.resourceUri`) exists in `resources/list`.
3. **Fast and slow tests separated.** The full suite takes over 40 minutes on this laptop because most files wait on Neon. I'd split it into `npm run test:unit` (no network, a few seconds), `npm run test:integration` (Neon) and `npm test` (both). Then the fast part runs on every change and in CI.

## 2. Three layers

### Unit tests (Workers runtime, no Neon)
Pure logic: CSV parsing and row checks, `redact`, `untrusted`, the confirmation seal (HMAC, expiry, bound to company/user/tool/arguments), tenant key builders, report totals and parameters, event signatures and retry delays, scope resolution, input schemas (limits, enums, no `orgId` field).
**Catches that the others don't:** off-by-one and edge cases (empty CSV, an expired seal one second late, a wrong HMAC byte) cheaply and in seconds, with the exact line that broke. Integration tests would only show "the import failed".

### Integration tests over MCP (Workers runtime + real Neon branch `step-17`)
Real JSON-RPC to `/mcp` with real tokens for **two companies** (A, B) and **two users in one company** (admin, member). They cover the paths a client really takes: tool → tenant module → RLS transaction → Neon; the queue consumer and DLQ; the Workflow and its approval; tasks/*; events/* and the relay; Durable Objects named from the token.
**Catches that the others don't:** wiring and boundaries. A wrong binding, a missing `set_config`, a policy that lets B's rows through, a DO named from input, a scope not enforced, a removed member who still gets through. Unit tests mock exactly these parts away, and an eval never sees them.

### Eval set (Claude API, against the deployed staging server)
30 realistic prompts from a sales manager (admin) and staff (member), each with the expected tool, arguments and widget (prompt 4). It runs in two parts:
- **Choice-only:** send the prompts with the server's `tools/list` definitions and check which tool and arguments the model picks, without running anything.
- **Live read-only run:** the server attached through the MCP connector, read tools only.

The existing `evals/retrieval` set keeps checking search quality (cites or abstains).
**Catches that the others don't:** whether the *model* understands the tool set. Overlapping tools (for example list_recent_events vs get_import_status vs get_report_status for "what's new?"), vague descriptions, arguments the model invents. Every test can pass while Claude still picks the wrong tool. Evals cost a little per run, so they run before a release, not on every save.

### And the manual pass (claude.ai, Claude Desktop, ChatGPT)
Widgets rendering in each host, elicitation forms, task progress. Neither tests nor the API eval render a widget, so the screenshots come from here.

## 3. Order of work
1. Prompt 3: split the scripts (unit, integration), add the per-user-in-one-company file and the 27-tool round trip, and fill any unit gaps found while reading.
2. Prompt 4: `evals/` with 30 prompts and `npm run evals` (needs an Anthropic API key in `.dev.vars`).
3. Prompt 5 onwards: logging and traces, then ARCHITECTURE.md.
