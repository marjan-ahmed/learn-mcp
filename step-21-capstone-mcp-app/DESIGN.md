# Step 19 design: an intent-driven sales dashboard

Status: **proposal for review** (prompt 2, plan only; no code has changed yet).

The user asks in plain language ("how did we do last quarter?"), and the model
chooses and fills the right screen with live Neon data, in Claude and in ChatGPT.
The server decides what each screen *can* contain and runs every query; the model
decides *which* approved screen answers the question.

Book background: [20.10 Should the AI design the screen?](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/screens-the-ai-designs/)
(fixed, approved-parts and open screens), [20.4 Who does a click act as?](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/who-a-click-acts-as/),
[20.7 What if the data holds page code?](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/untrusted-text-on-the-screen/),
[20.15 How do the pieces fit together?](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/how-the-pieces-fit/).

## 1. Where we start (step 18, as copied)

28 tools. Four of them show a widget, one widget each:

| Tool | Widget (`ui://stockroom/...`) | Level |
| --- | --- | --- |
| `get_sales_summary` (month, product, customer) | `sales-chart-v1` | fixed |
| `list_orders` | `orders-table-v1` | fixed |
| `create_order` | `order-form-v1` | fixed |
| `generate_sales_report` | `task-status-v2` | fixed |

Everything else answers in text only, including `answer_business_question`,
whose ten named questions (revenue by category or city, slow movers, inactive
customers, largest orders, average order value, ...) already have tenant-scoped
SQL in `src/sales/questions.ts`. The `monthly-sales-review` skill covers one
month and composes by calling several tools, each showing its own widget.

So today the model can only pick *one fixed screen per tool*. It cannot put
"revenue, the trend and the top products" on one screen, and half the answers
the server can compute are never shown visually.

## 2. The design in one sentence

Add **one read-only tool, `show_sales_dashboard`, whose input is a short list of
approved panel names**, and **one dashboard widget that renders each panel with a
component from the shared widget library**. The model composes (approved parts);
the server owns every query, every component and every row.

```
user intent ──> model picks tool + panels ──> show_sales_dashboard({ period, panels })
                                                   │  tenant from the token (never input)
                                                   │  forTenant(): one transaction, RLS
                                                   ▼
                                  structuredContent { period, panels: [{ panel, kind, data }] }
                                                   ▼
                     ui://stockroom/dashboard-v1  ──>  KpiRow | Chart | Table | JobList | EventList
```

### 2.1 The panel catalog (the contract the model chooses from)

Each panel has a fixed component (`kind`) and a fixed query that already exists or
is small to add. The model can't add a panel, a column or a query.

| Panel | Kind (component) | Data source |
| --- | --- | --- |
| `kpis` | KPI row: revenue, orders, average order value, change vs the period before | `TOTALS_SQL` twice (this and previous period) |
| `revenue_trend` | Chart: columns by month | `SUMMARY_SQL.month` |
| `top_products` | Chart: ranked bars, with change vs previous period | `SUMMARY_SQL.product` (twice) |
| `top_customers` | Chart: ranked bars, with change vs previous period | `SUMMARY_SQL.customer` (twice) |
| `revenue_by_category` | Chart: ranked bars | `QUESTIONS.revenue_by_category` |
| `revenue_by_city` | Chart: ranked bars | `QUESTIONS.revenue_by_city` |
| `slow_movers` | Table | `QUESTIONS.slow_moving_products` |
| `inactive_customers` | Table | `QUESTIONS.inactive_customers` |
| `largest_orders` | Table (with sales threshold highlighted) | `QUESTIONS.largest_orders` + settings |
| `recent_orders` | Table (load more through `list_orders`) | `LIST_ORDERS_SQL`, limit 10 |
| `running_jobs` | Job list: imports and reports not finished | **new** query on `imports` and `reports` |
| `recent_events` | Event list | `OUTBOX_SQL` (as `list_recent_events`) |

### 2.2 Tool shape (`show_sales_dashboard`)

- Input (Zod 4, `z.object`): `from` and `to` (YYYY-MM-DD, both optional, default the
  last full month), `compare_to_previous` (boolean, default true), `panels`: array of
  the enum above, **1 to 6 items, no duplicates**, in the order to show. No company
  ID, no SQL, no free text.
- Output: `{ period, previous_period, currency, panels: [{ panel, kind, title, data, truncated }] }`,
  validated by one schema the widget imports as a type (as `summary-schema.ts` does).
- Text content: a short summary of each panel, so a client with no widget, or the
  model itself, still gets the numbers.
- Annotations: `readOnlyHint: true`, `openWorldHint: false`. Rate limited and audited
  like the other read tools. Description written for the model: *use it when the user
  wants to see several views at once or an overview; for one fixed view prefer
  `get_sales_summary` or `list_orders`.*
- Payload budget: at most 24 rows per panel and 6 panels, so the result stays small
  (book: keep responses small; the step 17 eval checks tool choice, not size).

## 3. Ten intents mapped

Controlled = one fixed widget the model only fills. Declarative = approved panels
the model combines. (Open screens, model-written HTML, are out on purpose: 20.10, 20.7.)

| # | Intent (as a user says it) | Tools, in order | Skill | Widget(s) | Level |
| --- | --- | --- | --- | --- | --- |
| 1 | "How did we do last quarter?" | `get_company_settings` (fiscal year start, currency), `show_sales_dashboard` panels `kpis, revenue_trend, top_products, top_customers` | `monthly-sales-review` (extended to quarters) | dashboard | declarative |
| 2 | "Give me my morning overview" | `show_sales_dashboard` panels `kpis, recent_orders, running_jobs, recent_events` (this month to date) | none | dashboard | declarative |
| 3 | "Compare this month with last month by product" | `show_sales_dashboard` panels `kpis, top_products` with `compare_to_previous: true` | `monthly-sales-review` | dashboard | declarative |
| 4 | "Where do our sales come from?" | `show_sales_dashboard` panels `revenue_by_category, revenue_by_city` | none | dashboard | declarative |
| 5 | "Which products aren't selling, and what's our clearance discount policy?" | `show_sales_dashboard` panel `slow_movers`, then `search_sales_policy` (cited text) | none | dashboard + cited text | declarative |
| 6 | "Which customers have gone quiet?" | `show_sales_dashboard` panel `inactive_customers`; on "why", `list_orders` with that `customer_id` | none | dashboard, then orders table | declarative, then controlled |
| 7 | "Show me Harbor Foods' orders from last week" | `get_sales_summary` `group_by: customer` (to get the id), `list_orders` with `customer_id` | none | orders table | controlled |
| 8 | "Create an order for 10 boxes of A4 paper for Harbor Foods" | `find_products`, `create_order` (confirmation, sealed `requestState`) | none | order form | controlled |
| 9 | "Add 5 more to my draft, then show it" | `add_to_draft`, `view_draft` | none | order form in draft mode (**new link**) | controlled |
| 10 | "Build this year's report, then approve it" | `generate_sales_report` (or `start_sales_report` + `get_report_status`), `approve_report` (admin, confirmation) | `monthly-sales-review` (event section) | task status | controlled |

The rule behind the levels: anything that writes, spends or approves (8, 9, 10), or
follows one job (10), stays a fixed screen with the server's confirmation.
Read-only questions about the business (1 to 6) are composed from approved panels.

## 4. Gaps to close (prompts 3 and 4)

1. **Widget library** (prompt 3): pull the components out of the four widgets into
   `widgets/shared/components/` (KpiRow, Chart, Table, JobList, EventList, OrderForm,
   TaskStatus) with consistent props and host theming. The four existing widgets
   keep their URIs and use the shared components; add `dashboard-v1`.
2. **`show_sales_dashboard`** tool and `src/sales/dashboard.ts` that maps a panel to
   its query, inside one `forTenant` transaction.
3. **`running_jobs` query**: the company's imports and reports that are queued,
   running or awaiting approval (tenant-scoped, RLS applies).
4. **Period comparison**: previous-period values for `kpis`, `top_products`,
   `top_customers`.
5. **`view_draft` widget link**: point it at the order form in a read-only draft mode.
6. **Skill update** (prompt 4): `monthly-sales-review` gains quarters (via
   `fiscal_year_start_month`) and a "choose what to show" table that names
   `show_sales_dashboard` panels; `references/tools-and-widgets.md` updated to match.
7. **Evals** (prompt 5): add these ten intents, and ten more, to `evals/cases.json`
   with the expected tool and panels.

## 5. Safety and tenancy (unchanged rules, applied to the new parts)

- The company comes only from the verified token; no tool or panel takes a company ID.
- Every panel query runs through `forTenant` (RLS, `set_config` per transaction).
- A widget action (load more, open a customer's orders) calls a tool through the host
  with the same user's token, and the server re-scopes it (20.4). The widget never
  sends a company or a raw ID it was not given.
- Every name from the data is rendered as text with React, never as HTML (20.7).
- Tool results that depend on the caller are never cached across companies.
- The cross-tenant suite gets a dashboard case: company A's panels never include
  company B's rows.

## 6. Decisions for you

1. **One dashboard tool with a panel list** (recommended above), or **no new tool**:
   the model calls several existing tools and each shows its own widget. The second
   is simpler but gives no single composed screen, and the text-only questions stay
   text-only.
2. **`answer_business_question` vs `show_sales_dashboard` overlap.** Recommended: keep
   `answer_business_question` for "what/which" questions answered in words, and the
   dashboard for "show me / overview"; the prompt 5 eval measures whether the model
   keeps them apart. Alternative: retire the overlap by giving
   `answer_business_question` a one-panel dashboard widget.
3. **Panel limit**: 6 per call (recommended) or fewer.
