# Step 19: Generative UI Dashboard

Live server: https://learn-mcp-step-19.marjan-ahmed.workers.dev/mcp (deployed 2026-12-17, version cea5d442-ffc6-4bdf-b9a5-12adfe7c60cb)

## Resources

Step 19 has its own resources, none shared with step 18:

- Worker `learn-mcp-step-19`
- D1 sign-in database `learn-mcp-step-19-auth`
- KV namespace for company settings
- Queues `learn-mcp-step-19-order-imports`, `learn-mcp-step-19-events` and their dead-letter queues
- Workflow `learn-mcp-step-19-sales-report`
- Hyperdrive config `learn-mcp-step-19` (query caching off) for Neon project `learn-mcp-3`, branch `step-19`

There is no staging stage and no dedicated enterprise database in this step. The free plan allows 10 Hyperdrive configs, and my first deploy failed on the account's cron trigger limit (error 10072) until I removed step 18's staging cron.

## What was built

1. **Copy.** Step 18 copied here as `learn-mcp-step-19`.
2. **Design.** `DESIGN.md` maps ten user intents to the tool, skill and widget that answer each one.
3. **Widget library.** The four widgets (sales chart, orders table, order form, report panel) share one set of components: KPI card, table, chart, form and report. They follow the host's theme and render data as text only.
4. **The dashboard.** `show_sales_dashboard` takes up to 6 of 12 approved panels, chosen by the model from the question: kpis, revenue_trend, top_products, top_customers, revenue_by_category, revenue_by_city, slow_movers, inactive_customers, largest_orders, recent_orders, running_jobs and recent_events. It takes a named `period` (this_month … last_year), which the server works out. "This month so far" is compared with the same days of last month.
5. **Lookups that show nothing.** `find_customers` (new) and `find_products` (now also matches names word by word) give the model ids without opening a table or chart.
6. **The skill.** `monthly-sales-review` says which tool and panels answer each kind of question.
7. **Evaluation.** `evals/dashboard-cases.json` has 20 prompts, each with exactly one expected tool or a fixed chain. `EVAL-RESULTS.md` holds every run.

## Evaluation results

Each run was checked against the server's own logs, which record every tool call and which client made it. Full tables are in `EVAL-RESULTS.md`.

| Run | Client | Result |
| --- | --- | --- |
| 1 | ChatGPT, before the fixes | 12 pass, 7 fail, 1 not run |
| 2 | ChatGPT, after the fixes but with its old tool list | 11 pass, 7 fail, 1 not seen |
| 3 | ChatGPT, 7 of 8 prompts in the logs | 1 pass, 1 pass with a note, 3 partial, 2 fail |
| 1 | Claude, all 20 in one chat | 17 pass, 1 partial, 1 fail, 1 pass with a detail not verified |

Bugs found and fixed:

- **Lookups opened extra screens.** The model opened tables and charts only to find ids. Fixed with `find_customers`, the name match in `find_products`, and descriptions that name the lookup tools.
- **Publish panel showed red text.** ChatGPT returns approve_report's "type PUBLISH" answer as an error, so the panel never showed the PUBLISH box. The panel now reads the code either way; publishing worked in both clients.
- **Comparison wording.** Comparisons, quiet customers and slow movers went to `answer_business_question`. Its description now sends lists, breakdowns and comparisons to the dashboard.
- **Wrong periods.** The model worked out dates itself; the server now does it from a named period.


## Tenant isolation

Every dashboard panel, lookup and widget runs through the tenant module, so the company comes only from the verified token and row-level security is forced on every business table. The cross-tenant suites are `test/tenancy/data.test.ts` (guessed IDs, read tools, row-level security with the WHERE clause removed), `test/tenancy/membership.test.ts` (switching company, removal, demotion) and `test/tenancy/surfaces.test.ts` (every tool, resource URI, prompt name and KV key). `surfaces.test.ts` did not run locally in this step: it needs the enterprise dev database config, which I don't have.

## Commits so far

- `ae93a01` step 19: copy initial files from step 18
- `fcebe22` step 19: add DESIGN.md with the dashboard design that maps ten intents to tools, skills and widgets
- `74c18c4` step 19: refactor the widgets into a shared component library (kpi card, table, chart, form, report) and add the dashboard widget
- `4f39e69` step 19: add show_sales_dashboard, link the widgets to their tools and extend the monthly-sales-review skill

The eval set, `find_customers` and the fixes after runs 1 and 2 are not committed yet.

## Manual check

TODO(me): Works in claude.ai or Claude Desktop:
TODO(me): Works in ChatGPT:

## Screenshots

- `claude.png`: three intents giving three different dashboards in Claude: "Give me my morning overview" (key figures, recent orders, jobs, activity), "Compare this month with last month by product" (top products) and "Where do our sales come from?" (revenue by category and city).
- `chatgpt.png`: two intents giving two different widgets in ChatGPT: "Compare this month with last month by product" (the dashboard) and "Build this year's sales report so I can approve it" (the published report panel).

## Where generative UI worked well, and where a fixed UI would be better

Generative UI is better when you have smaller components and their representation. for example, let's talk about in this case we had developed it. there are multiple types of data user can ask because we have implemented 25+ tools, so when user about the data like top productions, top consumers, inactive accounts, orders, and many more things, user prefer not to see in a shredded way under each tool consuming more tokens. If we just make a generalized dashboard depending on the user's query, claude can adjust tools in the dashboard by matching it with the user's query

## Practice questions

I answered 1 to 4 myself; Claude answered 5 to 15 for me, so only 1 to 4 count as my own score.

- 1 C ✓
- 2 B ✗ (right answer D: the company comes from the verified token, never from the widget)
- 3 A ✓
- 4 C ✗ (right answer D: run the evals in ChatGPT first, then fix the descriptions where it fails)
- 5 C ✓ 
- 6 B ✓ 
- 7 A ✓ 
- 8 B ✓ 
- 9 D ✓ 
- 10 A ✓ 
- 11 C ✓ 
- 12 A ✓ 
- 13 D ✓ 
- 14 B ✓ 
- 15 B ✓ 

score: 13/15

My own score: 2 of 4. To read again: [20.4 Who does a click act as?](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/who-a-click-acts-as/) (question 2) and [20.15 How do the pieces fit together?](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/how-the-pieces-fit/) (question 4).

## Reflection

- **What I learned**: I learned about the generic intent based UI generated by AI based on user's query
- **What was hard, and how I got past it**: as I don't have claude api tokens, and money to re-buy. I tried chatgpt 3 runs manually because something wasn't expected as it should be. But talking about claude, it works way better then gpt 
- **What I will learn next on my own**: I will learn about the good looking ui, and A2UI and other gen ui for agent infra like mcp
