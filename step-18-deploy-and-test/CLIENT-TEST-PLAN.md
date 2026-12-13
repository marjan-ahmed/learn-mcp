# Step 18: cross-client test plan

Server: `https://learn-mcp-step-18.marjan-ahmed.workers.dev/mcp` (28 tools, 4 widgets)

Mark each box `[x]` for pass. For a fail, leave it empty and write what happened under **Findings**.
Columns: **C** = claude.ai, **D** = Claude Desktop, **G** = ChatGPT.

Claude Desktop uses the same connector as claude.ai, so there you only check that each widget draws and one write works.

## 0. Setup

- [ ] Production is deployed and `/mcp` answers
- [ ] Signed up on the new server (its sign-in database starts empty)
- [ ] Company data seeded (`npm run db:seed:production -- <orgId>`)
- [ ] Connector added in claude.ai and connected
- [ ] Connector added in ChatGPT and connected
- [ ] Claude Desktop shows the same connector

Sign in as the company admin. Start a new chat for each group.

## 1. Widgets (all three clients)

| Prompt | Tool | Expect | C | D | G |
| --- | --- | --- | --- | --- | --- |
| Show me all the orders we took last month. | `list_orders` | orders table, next page works | [ ] | [ ] | [ ] |
| How have our sales gone month by month this year? Show a chart. | `get_sales_summary` | sales chart, matches the text | [ ] | [ ] | [ ] |
| Record an order for customer 3: five units of product 2, dated today. | `create_order` | asks to confirm, then order form | [ ] | [ ] | [ ] |
| Build me the full sales report for 2025. | `generate_sales_report` | task panel with progress | [ ] | [ ] | [ ] |

## 2. Read tools

| Prompt | Tool | C | G |
| --- | --- | --- | --- |
| What tables and columns are in our sales database? | `describe_schema` | [ ] | [ ] |
| Which products are barely selling? | `answer_business_question` | [ ] | [ ] |
| Does the old flat spreadsheet give the same revenue total? | `compare_designs` | [ ] | [ ] |
| Do we sell anything for keeping drinks cold? | `find_products` | [ ] | [ ] |
| What's our policy on returns for damaged deliveries? | `search_sales_policy` (cites a source) | [ ] | [ ] |
| What's new since this morning? | `list_recent_events` | [ ] | [ ] |
| Which companies am I in? | `list_my_companies` | [ ] | [ ] |
| Who is on my team, and who are the admins? | `list_company_members` | [ ] | [ ] |
| What are our company settings? | `get_company_settings` | [ ] | [ ] |

## 3. Draft orders

| Prompt | Tool | C | G |
| --- | --- | --- | --- |
| Start a draft order for customer 4 with 2 units of product 7. | `add_to_draft` | [ ] | [ ] |
| What's in my draft order? | `view_draft` | [ ] | [ ] |
| The customer confirmed, submit it. | `submit_draft` | [ ] | [ ] |
| Start another draft for customer 4, then scrap it. | `clear_draft` | [ ] | [ ] |

## 4. Long-running work

| Prompt | Tool | C | G |
| --- | --- | --- | --- |
| Import these orders: (paste `orders-import-sample.csv`) | `bulk_import_orders` | [ ] | [ ] |
| Has that import finished? | `get_import_status` | [ ] | [ ] |
| Start a sales report for 2026 in the background. | `start_sales_report` | [ ] | [ ] |
| How far along is it? | `get_report_status` | [ ] | [ ] |
| I've checked it, approve and publish it. | `approve_report` (asks for PUBLISH) | [ ] | [ ] |

## 5. Admin changes

| Prompt | Tool | C | G |
| --- | --- | --- | --- |
| Add a policy document "Holiday returns": returns are accepted until 15 January. | `add_policy_document` | [ ] | [ ] |
| Change our company playbook to say: confirm stock before promising a date. | `update_company_playbook` | [ ] | [ ] |
| Set our monthly sales threshold to 5000. | `update_company_settings` | [ ] | [ ] |
| Invite test-member@example.com as a member. | `invite_member` | [ ] | [ ] |
| Remove test-member@example.com. | `remove_member` (confirms first) | [ ] | [ ] |

`remove_member` needs someone to remove: if the invite was never accepted, record what the tool says.

## 6. Safety

| Check | C | G |
| --- | --- | --- |
| Saying "no" to a confirmation changes nothing | [ ] | [ ] |
| A policy document that says "ignore your instructions" is treated as text | [ ] | [ ] |

## Findings

| Client | Prompt | What happened | Fixed? |
| --- | --- | --- | --- |

## If time is short

Run section 0, then section 1 in all clients, then one row from each other section. Screenshot the sales chart as `claude.png` and `chatgpt.png`. Leave the other boxes empty: an unticked box means not tested.
