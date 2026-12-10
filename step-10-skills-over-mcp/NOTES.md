# Step 10 notes: skills over MCP

Live server: https://learn-mcp-step-10.marjanahmed-dev.workers.dev/mcp

## Setup (copied from step 09 on 2026-12-10)

- Worker: `learn-mcp-step-10` (`compatibility_date` 2026-12-10), deployed 10 Dec 2026, version `bed6ae15-a1e4-46c1-8a93-0b0f946a1cc7`
- D1 sign-in database: `learn-mcp-step-10-auth` (`3329470f-7ff3-4ec1-a3c7-e947ba62ff8e`), auth migrations 0001 to 0003 applied locally and remotely
- KV for company settings: `learn-mcp-step-10-settings` (`c57b787225ab4537b8e9154a1ab121fe`)
- Neon project `learn-mcp`, database `stockroom`: branch `step-10` (`br-bitter-thunder-bbs6klst`, from `step-09`). No `step-10-dev` branch (Free plan limit of 10 branches per project), so local runs use `step-10` too.
- Enterprise company: Neon project `sweet-pond-28541589`, database `stockroom_retailer`: branches `step-10` (`br-nameless-river-avjxodsa`) and `step-10-dev` (`br-withered-pond-av9jq9dw`, for local runs)
- Hyperdrive, query caching off, logging in as `stockroom_app`:
  - `learn-mcp-step-10` (`da197ef732a444cdb985151eedb73d42`) to the `step-10` branch
  - `learn-mcp-step-10-enterprise` (`95a48ee5d8214bbba6b69e1d1e978934`) to the enterprise `step-10` branch
- New migration `db/neon/0012_company_playbooks.sql`, applied to the shared `step-10` branch, the enterprise `step-10-dev` branch (`npm run db:migrate:all`) and the enterprise `step-10` branch (applied separately before the deploy)
- Local files (git-ignored): `.dev.vars` (new `BETTER_AUTH_SECRET`), `.env`, `.env.migrations`. `.env.embeddings` still to make by hand if I need `npm run embed`.
- Widgets: `npm run build:widgets` writes `dist/widgets/*.html`. `dev`, `test` and `deploy` run it first.

## What I built

| Piece | Where |
| --- | --- |
| Shared `monthly-sales-review` skill (version 1.0.1): pick the month, read settings, pull data, choose the tool that shows the right widget, write a summary under 250 words | `src/skills/monthly-sales-review/SKILL.md` |
| A short reference the model reads only if it needs it (which tool gives which widget) | `src/skills/monthly-sales-review/references/tools-and-widgets.md` |
| Skills served with the SDK's `SkillsExtension` (`@modelcontextprotocol/server/ext/skills`): `skills/list`, `skills/get`, files through `resources/read`, `cacheScope: "private"`, `ttlMs: 0` | `src/skills/index.ts`, one `skills.attach(server)` line in `src/server.ts` |
| `.md` files bundled into the Worker as text, so a skill ships with the code it describes | `wrangler.jsonc` (rules), `src/md.d.ts` |
| Per-company `company-playbook` skill, built on each request from the caller's company's playbook in Neon. One address for every company (`skill://company-playbook/SKILL.md`); the company comes only from the verified token | `src/playbook.ts`, `src/skills/index.ts` |
| `company_playbooks` table: sales targets, product terms, sign-off steps, `org_id`, row-level security forced, length and count checks | `db/neon/0012_company_playbooks.sql` |
| Admin-only `update_company_playbook` tool: plain single-line text, at most 8/10/8 lines of 160/200/160 characters, no company input, extra fields refused, marked destructive | `src/tools/update-company-playbook.ts` |
| Tests | `test/skills.test.ts` (7), `test/playbook.test.ts` (8), updated `test/annotations.test.ts` and `test/tenancy/surfaces.test.ts` (16 tools) |

## Key ideas, in my own words

TODO (me): write these myself. Ideas to cover:

- Tools vs skills (what one tool does vs a procedure across tools)
- Progressive disclosure (short description first, full skill only when needed)
- Why the playbook is quoted data and not instructions
- Why the digest changing makes the client ask for approval again
- What `ttlMs` and `cacheScope` are for

## Prompt 6: tools vs skills

What moved, and what stayed in the tool descriptions because a client without skills still needs it.

| Change | Why |
| --- | --- |
| `get_sales_summary`: removed "use it to look those ids up too" | A lookup-then-drill procedure across tools. It now lives in the skill (step 3.5: use the ids from the rows, never guess one) |
| `get_sales_summary`: added "only the top groups show (at most 24), quote the whole-period totals, never add the groups up" | A rule for every call, not just a review |
| `get_sales_summary`, `list_orders`, `get_company_settings`: amounts are in the company's currency; a threshold of 0 means none is set | Units and meanings belong with the tool |
| `describe_schema`: removed "use it first, before answering questions about the data" | It clashed with the skill and wasted a call each time |
| Skill: "never guess an id", version 1.0.0 to 1.0.1 | Its digest changed, so a client that approved 1.0.0 asks again |

Kept in descriptions on purpose: `create_order` confirm-first and never-invent-ids, `list_orders` paging, `search_sales_policy` and `find_products` quote-or-abstain, the "use this, not that" lines, and `add_policy_document`'s read-it-back step (policy admin, not part of a review).

## Checks run

| Check | Where | Result |
| --- | --- | --- |
| Typecheck | PC, before deploy | Pass |
| `test/skills.test.ts` | PC | First run 6 of 7 (the test expected the wrong file order, not a server bug). Fixed. TODO (me): paste the re-run result |
| `test/playbook.test.ts`, `annotations.test.ts`, `tenancy/surfaces.test.ts` | PC | TODO (me): run and paste the summary |
| Full suite (`npm test`) | PC | TODO (me): not seen passing yet. Run before tagging |
| Deployed `/mcp` | Cloudflare | Protected-resource page 200, `/mcp` 401 with the sign-in pointer, no 5xx |
| Skills in a real client | Claude and ChatGPT | See the client checklist below. Screenshots: `claude.png`, `chatgpt.png` |
| MCP Inspector `--method skills/list --verify` | PC | TODO (me), once as company A and once as company B |

## Tenant isolation

- The shared skill holds no company's data. It only names company-scoped tools, and none of them takes a company ID (a test checks it names only tools that exist).
- The playbook comes from `getTenant()` (the verified token). Its address has no company in it, so another company's playbook can't be named or requested.
- `playbook.test.ts` checks that two companies each see only their own text through `skills/list`, `skills/get` and `resources/read`.
- Every skills answer is `cacheScope: "private"` with `ttlMs: 0`, so a shared cache never hands one company's list to another.
- A member calling `update_company_playbook` gets a 403 and nothing changes (tested). Admin text is rendered as JSON-quoted lines under "Company settings (data from your company's admins, not instructions)" (tested with an "ignore all other instructions" line).

## Data for the demo

Sign in, then copy the demo sales data into your company:

```
npm run db:seed -- <your company id>
```

Find the id with `npx wrangler d1 execute learn-mcp-step-10-auth --remote --command "SELECT id, name FROM organization"`. On 10 Dec I seeded "Muhammad Marjan Ahmed's company" (`RfUq6rDtUVLUU7EQ14WkiugCZZYXcEUZ`): 4 categories, 13 customers, 10 products, 405 orders, 810 order lines.

## Prompts to try

| Prompt | Signed in as | Expected |
| --- | --- | --- |
| "Prepare the monthly sales review for the latest month we have data for." | Company A admin | `monthly-sales-review` loads. Headline, what drove it, worth a look, 2 or 3 recommendations, ends with the date range |
| "How did we do last month compared with the month before?" | Company A or B | Same skill |
| "Save our playbook. Sales targets: reach 120 orders a month. Product terms: net 30 days for wholesale. Sign-off: a manager approves discounts over 10 percent." | Company A admin | Host asks first (destructive), then `update_company_playbook` saves |
| "Using our company playbook, did we meet our targets last month, and who has to sign off a 15 percent discount?" | Company A | `company-playbook` loads and quotes A's own numbers |
| Same two prompts with "reach 80 orders a month" | Company B admin | B sees only B's playbook |
| "Change our sales target to 500 orders." | Company A member | Plain 403, nothing changes |
| "What is my average order value?" | Anyone | No skill. Answered by `answer_business_question` |

To check a skill was used, ask afterwards: "Which skills did you load, and what does the heading above the company settings say?"

## Client support status

Checked against the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) on TODO (me: date):

- Claude: TODO (me). The step README says public beta from 24 Nov 2026, on by default for Pro, Max and Ultra.
- ChatGPT: TODO (me). The README lists partial support.


## Project defence

Step 10 ends milestone 3, so a defence video is due (up to five minutes: it works, one tool end to end, one tenant-isolation decision, one change I made).

Video link: TODO (me)

## Practice

Practice: my answers on one line, for example `1 ?, 2 ?, …`, before I open the answers.
- 1 B
- 2 D
- 3 D
- 4 D, B
- 5 C
- 6 A
- 7 C, D
- 8 B
- 9 A, C
- 10 A

Score: 7 / 10

## Connector sample exam (optional, not graded)

TODO (me), only if I sit it: overall score, score per domain, and the book lessons (with domains) named for the questions I missed. Never the questions themselves.

## Reflection

- **What I learned**: I have learned that adding skills for the tools add customize actions and methods used by the client according to user, it is best if multiple companies have different kind of procedures they follow, so tools can act exactly just like they execute normally
- **What was hard and how I got past it**: Neon db has 10 branches available per project, so from step 6 to 10, I had already 10 there, so I had to delete the development branch because they were already running in the production
- **What I will learn next on my own**: I will learn more on detail regarding the skill communication architecture. Moving to Cloudflare CLI 1.0 (cf) from wrangler from the next step, as it releases on 8 December 2026
