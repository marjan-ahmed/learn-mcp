# Step 09 notes: generative UI with MCP Apps

Live server: https://learn-mcp-step-09.marjanahmed-dev.workers.dev/mcp

## Setup (copied from step 08 on 2026-12-10)

- Worker: `learn-mcp-step-09` (`compatibility_date` 2026-12-10), deployed 10 Dec 2026, version `8b0d62f4-72cc-41df-a70b-4a909ad722f9`
- D1 sign-in database: `learn-mcp-step-09-auth` (`e87095fe-225e-4a4e-9abc-8ba998040f5d`)
- KV for company settings: `learn-mcp-step-09-settings`
- Neon project `learn-mcp`, database `stockroom`: branch `step-09` (`br-quiet-mode-bb84dktf`, from `step-08`). No `step-09-dev` branch, because the Free plan allows 10 branches per project.
- Enterprise company: Neon project `sweet-pond-28541589`, branches `step-09` and `step-09-dev`
- Hyperdrive: `learn-mcp-step-09` and `learn-mcp-step-09-enterprise`, query caching off
- Local files I made by hand (git-ignored): `.dev.vars`, `.env`, `.env.migrations`, `.env.embeddings`
- Widgets: `npm run build:widgets` writes `dist/widgets/*.html`. `dev`, `test` and `deploy` run it first.

## What I built

| Piece | Where |
| --- | --- |
| Table page for `list_orders`, with "Load more" | `widgets/orders-table/` |
| Chart page for `get_sales_summary`, columns by month or ranked bars, plus a figures table | `widgets/sales-chart/` |
| Form page for `create_order`, with a receipt and a "record another" form | `widgets/order-form/` |
| Shared formatters, the app hook and the base CSS | `widgets/shared/` |
| The three `ui://stockroom/...-v1.html` addresses, deny-all CSP, `prefersBorder` | `src/ui/widgets.ts` |
| Each tool linked to its page with `registerAppTool` and `_meta.ui.resourceUri` | `src/tools/list-orders.ts`, `get-sales-summary.ts`, `create-order.ts` |
| Zod types shared by tool and widget (types only in the widgets) | `src/sales/orders-schema.ts`, `summary-schema.ts`, `create-order-schema.ts` |
| Build script that runs one Vite build per widget folder | `scripts/build-widgets.ts` |
| Tests: tool-to-page links, CSP, no outside URLs, size budget (600 KB per page) | `test/widgets.test.ts`, `test/tenancy/surfaces.test.ts` |

No new backend tool. The widgets reuse the three step 8 tools, which you asked for.

## Key ideas, in my own words

- **A page is a resource, not a result.** The tool returns data. The host fetches `ui://...` separately and renders the page with that data.
- **The model chooses the widget by the tool, not the page.** It sees names, titles and descriptions, so the wording in those decides between a table, a chart and a form. See Prompt 6 below.
- **The page calls back through the host.** `app.callServerTool` sends a normal `tools/call` with the user's token. The company comes from the token. The page never sends a company ID.
- **Pages hold no data.** Every page is static HTML. A widget that was open for one company can't show another company's rows, because it has none until a tool call returns them.
- **Writes need care.** `create_order` isn't safe to repeat, so the form guards against a double click, and a timeout says "may or may not have been saved" rather than inviting a retry.


## Checks run

| Check | Where | Result |
| --- | --- | --- |
| Widget, annotations and tenancy-surface tests | My container, against local Postgres 16 with pgvector | 26 of 26 pass |
| Full suite | My container | 245 of 252 pass before the widget work. The 7 failures came from the local database user, not the widgets. Not re-run after the widgets. TODO (me): run `npm test` on the PC and paste the summary. |
| Typecheck and widget build | PC | Pass. Each page is about 455 KB (`order-form` 459.3 KB, `orders-table` 454.2 KB, `sales-chart` 455.2 KB). |
| Deployed `/mcp` | Cloudflare | GET returns 401 with the sign-in metadata, and no 5xx. Startup 208 ms. Upload 8.2 MB, 1.6 MB gzipped. |
| Widgets in a real client | Claude and ChatGPT | TODO (me), using the checklist below |

## Data for the demo

Sign in, then copy the demo sales data into your company:

```
npm run db:seed -- <your company id>
```

Your company id is the `organization` id in `learn-mcp-step-09-auth` (run `npx wrangler d1 execute learn-mcp-step-09-auth --remote --command "SELECT id, name FROM organization"`). Without this, the company has no orders and every widget shows an empty state. On 10 Dec the demo data was missing for my company, which is why "No orders" appeared.

## Prompts to try

Each row should give a different widget. Model choice is not verified until you try it in each client.

| Prompt | Expected widget | Notes |
| --- | --- | --- |
| "Show me my latest orders." | Table | Newest first, 20 rows |
| "What did Amna Traders order recently?" | Table | Filtered to one customer |
| "Chart my revenue by month this year." | Chart, by month | Columns with Orders, Revenue and Average order |
| "Who are my top 5 customers?" | Chart, ranked bars | group_by customer, limit 5 |
| "Compare my best-selling products." | Chart, ranked bars | group_by product |
| "Record an order for Amna Traders: 3 Label Printer." | Form (receipt and "record another") | Approval first. The form appears after a saved order. |
| "What is my average order value?" | No widget | Answered in text by `answer_business_question` |

## Prompt 6: descriptions that steer the model

The model never sees the widgets when it chooses. It sees tool names, titles and descriptions, so that is where the steering lives.

| Tool | Widget | Title | Chosen when the user says |
| --- | --- | --- | --- |
| `list_orders` | table | Show my company's orders | show, browse, find, "latest orders", one customer's orders |
| `get_sales_summary` | chart | Chart my company's sales | chart, graph, compare, trend, "biggest customers", "best products" |
| `create_order` | form | Record a sales order | record, place, enter or add an order |

`answer_business_question` also changed. Its description used to say "use it whenever the user asks about their sales", which would beat the chart on every revenue question. It now keeps single figures and short lists, and sends "see, chart or compare" to `get_sales_summary`.

## Limits I know about

- **No blank form.** The form opens only after a `create_order` call, because this step adds no backend tool. A blank form first would need a new tool.
- **The form's lists are partial.** Customers and products come from `get_sales_summary`, so ones with no sales don't appear, and only the top 24 by revenue show.
- **Approval.** `create_order` is a write, so ChatGPT and Claude may ask before each call.
- **Model context.** After a save the page tells the model quietly (`updateModelContext`), but only where the host supports it.

## Client test checklist

Run each item in Claude web, Claude Desktop and ChatGPT (Plugins). Note what you see in the table below.

1. **Connect:** add the URL, sign in, and check the tool list. Remove and re-add the connector; sign-in should work again.
2. **Widget choice and rendering:** each prompt in the table above shows its widget.
3. **Height and border:** the widget fits its content, with no inner scrollbar, and the border shows.
4. **Text answer:** the figures also appear in the model's reply.
5. **Theme:** switch light and dark with a widget on screen. It follows, and stays readable.
6. **Host styles:** fonts and colours match the host. Without host variables, the fallback still looks right.
7. **Load more:** adds the next page in the same widget, and the model doesn't call `list_orders` again.
8. **Form lists:** a blank form fills its customer and product lists through the widget's own calls.
9. **Save:** a valid order shows a new receipt, and `list_orders` shows it once.
10. **No re-recording:** after a save, "thanks" doesn't record it again, and "what did I just record?" knows about it.
11. **Double click:** one order only.
12. **Other company:** a second company's user sees only its own data.
13. **Errors:** an order dated tomorrow shows the refusal inside the form. Empty customer, repeated product or quantity 0 shows an inline message and no call. A backwards date range shows an alert. A period with no sales says "No sales for this period yet."
14. **Signed out:** after revoking the connector, "Load more" or Submit shows a clear error, not a blank widget.



## Practice

Practice: TODO (me): write my answers here first, for example `1 ?, 2 ?, …`, before I open the answers.

- 1 A
- 2 B
- 3 D
- 4 D
- 5 A
- 6 B
- 7 B
- 8 B
- 9 B
- 10 A

Score: TODO / 10

## Reflection

- **What I learned**: how should the data not always come out as text, but adding the ui components the widget make it better UI/UX for the customer
- **What was hard and how I got past it**: the hard part was to get the local result before deploying and testing into ai clients in modelcontextprotocol/inspector because of oauth, so I dont do that, i know its my bad. But now I know, that we can wee access token in authoziation fields when adding server to the inspector and it will connect
- **What I will learn next on my own**: how to test connector and its widgets before deploying into production 
