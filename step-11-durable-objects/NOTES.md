# Step 11 notes: Durable Objects (draft orders and rate limits)

Live server: https://learn-mcp-step-11.marjanahmed-dev.workers.dev/mcp

## Setup (copied from step 10 on 2026-12-10)

- Worker: `learn-mcp-step-11` (compatibility date 2026-12-10), deployed 10 Dec 2026, version `517a7d52-be0d-42c0-ba8a-0ba30b21e808`
- Moved from Wrangler to the Cloudflare CLI (`cf`) in this step: `cloudflare.config.ts`, `vite.config.ts`, `vite.shared.ts` (zod alias and `.md` as text). `wrangler.jsonc` is deleted.
- Durable Object: class `UserState`, SQLite storage, binding `USER_STATE`
- D1 sign-in database: `learn-mcp-step-11-auth` (`df78fd17-b216-4a73-80ec-95bed47cc82f`)
- KV for company settings: `learn-mcp-step-11-settings` (`12cf896d8ea744e3bc5b379b68936cff`)
- Neon project `learn-mcp`: branch `step-11` (`br-curly-hat-bbfysnzs`, from `step-10`), used for local runs too
- Hyperdrive `learn-mcp-step-11` (`bf40202970ba4d1aaed72ae114305253`), query caching off
- No dedicated enterprise database in this step (Free plan limits), so every company here is on the shared tier
- New migration `db/neon/0013_order_draft_id.sql`: `orders.draft_id`, unique per company
- Demo data: `npm run db:seed -- <orgId>` after signing up

Commands:

- `npx cf auth login` once, before `npm run dev` or a deploy
- Deploy: `npm run build`, then `npx cf deploy --prebuilt --secrets-file .dev.vars`
- Local D1: `npx cf d1 migrations apply df78fd17-b216-4a73-80ec-95bed47cc82f --dir db/d1-auth --local`

## What I built

| Piece | Where |
| --- | --- |
| `UserState`: one object per user per company, holding the draft order and the write-call log | `src/state/user-state.ts` |
| `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` | `src/tools/draft-order.ts` |
| `submit_draft` saves through the same `saveOrder` as `create_order`, and clears the draft only after the order is saved | `src/sales/create-order.ts` |
| The draft's ID is stored on the order, so submitting the same draft again can't create a second order | `db/neon/0013_order_draft_id.sql` |
| At most 20 write-tool calls per user in any 60 seconds, checked first in all 9 write tools; the error says how long to wait | `src/tools/write-limit.ts` |
| An alarm deletes a draft left unchanged for 24 hours (viewing it is not a change) | `src/state/user-state.ts` |

Tables inside each object: `draft` (at most one row), `draft_lines` (one per product), `write_calls` (times of recent writes).

| Tool | Read only | Destructive | Idempotent |
| --- | --- | --- | --- |
| `add_to_draft` | no | no | no |
| `view_draft` | yes | no | yes |
| `clear_draft` | no | yes | yes |
| `submit_draft` | no | no | yes |

## How a Durable Object behaves

- The `/mcp` handler stays stateless (`createMcpHandler`). State is in an object found by name, not by MCP session (the old `McpAgent` pattern).
- With no requests, the object can leave memory after about 10 seconds. Its SQLite storage and alarm stay, and the alarm wakes it.
- A real order is never kept in the object. It goes to Neon.

## Tenant isolation

- The object's name is `org:<orgId>:user:<userId>`, built by `tenantObjectName` from the verified token. No tool takes a user, company or draft ID.
- The name must never come from tool input: the model could be talked into opening another user's or company's draft.
- Tests: the same user ID in two companies gets two objects (`test/user-state.test.ts`), and one company sees neither another's draft nor its products (`test/draft-order.test.ts`).
- Gap: the `test/tenancy/` suite needs the enterprise database, which this step doesn't have. **It has not passed in step 11.**

## Checks run

| Check | Result |
| --- | --- |
| Typecheck, `cf build`, `cf deploy --dry-run` | Pass |
| `draft-order`, `annotations`, `user-state`, `query-scope`, `create-order`, `data-matrix` | 60 of 61. One failure: two orders saved at the same moment, "Connection terminated unexpectedly". Not rerun to completion |
| `write-limit` (including 30 simultaneous calls: exactly 20 get through) | Pass |
| `draft-expiry` and `user-state` | 6 of 6 |
| Tests for `create_order`, company, playbook and policy documents after the write limit and alarm were added | Rerun stopped before finishing. TODO (me) |
| Full suite (`npm test`) | Not seen passing. Last full run was before the move to `cf`: 228 passed, 4 failed, 41 skipped. TODO (me) |
| Deployed server | Resource page loads, `/mcp` without a token gives 401, sign-in page 200 |

## Client tests

| Test | Claude | ChatGPT |
| --- | --- | --- |
| Draft built over three messages (258.00, 297.00, 426.00) | Pass | Pass |
| Submit | Pass, order 406 | Pass, order 407 |
| "Submit it again" | No second order | No second order |
| 30 `clear_draft` calls | 23 worked, 7 refused by the rate limit, 1 blocked by the app's auto mode | TODO (me): add the screenshot |
| Screenshot | `claude.png` | `chatgpt.png` (stops before the rate-limit result) |

- Orders 406 and 407 look identical because they are two drafts, one submitted from each app.
- In both apps the model saw there was no draft on "submit it again". The server's own guard against a double submit is covered by `draft-order.test.ts`.
- 23 successes is not a bug: the limit is 20 in any 60 seconds, and the batch ran long enough for early calls to expire.

## Dashboard

Cloudflare dashboard, **Durable Objects**, the `UserState` namespace, **Data Studio**, then the object's name. `_cf_METADATA` is Cloudflare's own table and refuses reads (`SQLITE_AUTH`).


## Practice

- 1 A
- 2 D
- 3 B
- 4 C
- 5 B
- 6 C, D
- 7 B, A
- 8 D, B
- 9 C
- 10 A, C
- 11 D
- 12 B
- 13 B, A
- 14 C
- 15 D

## Reflection

- What I learned: I learned about the durable objects, and the difference between KV and DO in terms of consistency, latency, rate limiting
- What was hard and how I got past it: the hard part was to understand the difference between kv and do. But I manage to compare it by viewing yt videos related to it
- What I will learn next on my own: how chat applications can be made using worker's durable object
