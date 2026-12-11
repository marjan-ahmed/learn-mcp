# Step 12 notes: Queues (bulk order imports)

Live server: https://learn-mcp-step-12.marjan-ahmed.workers.dev/mcp

## Setup (copied from step 11 on 2026-12-11)

- Worker: `learn-mcp-step-12` (compatibility date 2026-12-11), deployed 11 Dec 2026, version `a06c2c31-e909-46fc-b974-3e188e2ba5eb`, on my Cloudflare account "marjan ahmed" (`fa0f42933edd41ccd513e82b45bc574e`). My login reaches two accounts, so every `cf` command for this step sets `CLOUDFLARE_ACCOUNT_ID` to that account.
- Queues: `learn-mcp-step-12-order-imports` and its dead-letter queue `learn-mcp-step-12-order-imports-dlq`. The step number is in the names so a later step that copies this config can't take this step's messages (a queue has one consumer).
- One Worker plays every role: producer (`env.ORDER_IMPORTS`, used by `bulk_import_orders`), consumer of the import queue, and consumer of the dead-letter queue (`queue()` in `src/index.ts`)
- D1 sign-in database: `learn-mcp-step-12-auth` (`d7048a4e-3ed3-4566-b9a7-00b2ec923050`)
- KV for company settings: binding `SETTINGS` (`811648b2c04041249a8a024d162c80de`)
- Hyperdrive `learn-mcp-step-12` (shared) and `learn-mcp-step-12-enterprise`, query caching off on both
- New Neon migrations: `0014_order_imports.sql` (`imports`) and `0015_import_rows.sql` (`import_rows`, plus `orders.import_id` / `orders.import_ref`, unique per company). Applied to the shared and the enterprise database with `npm run db:migrate:all`.
- Demo data: `npm run db:seed -- <orgId>` after signing in (my company on the live server: `yTj78F9kad8dpXiIzstbOUubiTDUvzak`)
- First deploy of a new Worker needs its secret at deploy time: `npx cf deploy --secrets-file <file>` (the file is deleted afterwards, never committed)

## What I built

| Piece | Where |
| --- | --- |
| `bulk_import_orders`: checks the CSV's shape and limits, saves an `imports` row, sends batches of whole orders (up to 50 rows) to the queue in the tenant envelope, answers at once with an `import_id` | `src/tools/bulk-import-orders.ts`, `src/imports/csv.ts`, `src/imports/message.ts` |
| Row checks (dates, ids, quantities, one customer and date per order, no product twice). An order is imported whole or not at all | `src/imports/rows.ts` |
| Queue consumer: one message = one transaction through the tenant router, re-checks the user's role in D1 before writing, records one result per row | `src/imports/consumer.ts` |
| Dead-letter queue consumer: marks the rows of a message that ran out of retries as failed, so the import still finishes | `src/imports/consumer.ts` (`recordGaveUp`) |
| `get_import_status`: rows done, rows failed with reasons, finished or not, only for the caller's own imports. Above 10 failures it returns the 5 commonest reasons with example rows | `src/tools/get-import-status.ts` |

| Tool | Read only | Destructive | Idempotent |
| --- | --- | --- | --- |
| `bulk_import_orders` | no | no | no (a second call imports the rows again) |
| `get_import_status` | yes | no | yes |

## Which errors retry and which don't

The rule: retry only when the work is fine and the world was not. If the same message would fail the same way next time, a retry just wastes attempts and delays the import, so record the problem and ack.

**Retried** (the consumer's `catch` calls `msg.retry()` for that one message):

- anything thrown while talking to Neon or D1: a dropped Hyperdrive connection, a Neon compute still waking up, a timeout, a deadlock
- the delay grows with each attempt: 30 s, 60 s, 120 s, then capped at 300 s (`30 * 2^(attempts-1)`)
- the queue allows 3 retries (`maxRetries: 3`). After that Cloudflare moves the message to `learn-mcp-step-12-order-imports-dlq`, whose consumer marks all its rows failed with "Import these rows again", so the import still finishes instead of waiting forever. (A dead-letter queue with no consumer keeps messages for 4 days, then deletes them.)

**Not retried** (logged, and the message is acked):

| Case | What happens |
| --- | --- |
| The message doesn't match `ImportBatchSchema` | Logged as `bad_message`; nothing written |
| The import doesn't exist for this company (RLS hides other companies' imports) | `unknown_import` |
| The import was started by a different user than the envelope says | `wrong_user` |
| The import is already finished, refused or failed | `not_active` |
| The user is no longer a member, or no longer an admin | The import is marked `refused` with a reason; no more orders are written |
| A bad row (bad value, unknown customer or product, product twice) | Recorded in `import_rows` with a reason the user can act on |

Batch settings for the import queue: `maxBatchSize: 10` messages, `maxBatchTimeout: 5` s, `maxConcurrency: 2` consumers at once (so a big import can't use up all the database connections). Messages in a batch are handled one at a time, and each is acked or retried on its own, so one failure doesn't repeat the messages before it.

## Why a retry can't create an order twice

Queues deliver **at least once**: the same message can arrive twice (a retry after a crash, or a redelivery). So the consumer must be idempotent: handling a message twice must leave the same result as handling it once.

1. **One message = one transaction.** A message's orders and its row results commit together. A crash before the commit leaves nothing behind, so the retry starts clean.
2. **Each order has a key.** An imported order stores `import_id` and `import_ref` (the CSV's order_ref), with a unique index on `(org_id, import_id, import_ref)` (`0015`). `saveOrder` looks that key up after taking the company's order lock, and if the order is already there it returns it instead of creating another. Two deliveries racing at the same moment still create only one order: the lock makes them take turns, and the unique index would refuse a second row anyway.
3. **Each row result has a key.** `import_rows` has the primary key `(org_id, import_id, row_no)` and the insert uses `ON CONFLICT DO NOTHING`, so a second delivery can't record a row twice.
4. **Progress is counted, not stored.** There are no counters to bump twice. The import is finished when `import_rows` has a result for every row, and the import row is locked (`FOR UPDATE`) while that is checked.

Proof on the live server: the second ChatGPT import created exactly 5 orders (406 to 410) for its 7 good rows, and no `(import_id, import_ref)` pair appears twice.

The tool itself is **not** idempotent: every `bulk_import_orders` call is a new import with a new `import_id`, so sending the same file twice imports its orders twice. That's why its `idempotentHint` is false and its description tells the model not to call it twice.

## Tenant isolation

- Every message carries the tenant envelope (`orgId`, `userId`, `requestId`) from the verified token. The consumer reads the company's database from the tenants table, never from the message, and writes through `forTenant`, so row-level security applies.
- The consumer checks the import belongs to that company and was started by that user, then re-checks in D1 that the user is still an admin. If not, the import is marked `refused` with a reason.
- `import_rows` has `org_id`, row-level security forced on and the tenant policy (checked by `test/data-matrix.test.ts`).
- Gap: the checklist asks for a test that removes the user mid-import and shows the remaining batches refused. 

## Checks run

| Check | Result |
| --- | --- |
| Typecheck | Pass |
| `import-rows` (14), `bulk-import-csv`, `annotations`, `write-limit`, `create-order`, `query-scope`, `data-matrix`, `rls-gaps` | Pass |
| `draft-order` | 4 tests pass; its cleanup hook timed out (slow Neon that day) |
| Deployed server | `/mcp` without a token gives 401 with `WWW-Authenticate`, resource metadata 200 |


## Data for the demo

`orders-import-sample.csv`: 13 rows making 10 orders. INV-1001, 1002, 1003, 1009 and 1010 are good. INV-1004 has date `14/03/2025`, INV-1005 has quantity 0, INV-1006 has customer 9999, INV-1007 has product 9999, INV-1008 repeats product 6 (so both its lines fail). Expected: 7 rows imported, 6 failed.

Before the first import on a new deployment, copy the demo data into your company: `npm run db:seed -- <your company id>` (a new D1 means a new company with no data).

## Prompts to try

| Prompt | Signed in as | Expected |
| --- | --- | --- |
| "Import these orders for my company with bulk_import_orders, exactly as given." plus the CSV | Admin | Import ID at once, status queued |
| "Check that import every 15 seconds until it's finished. Then tell me how many rows were imported, which failed, and how to fix each one." | Admin | Finished, 7 imported, 6 failed with reasons |
| "List my latest orders." | Admin | The 5 new orders |
| The same CSV again | Admin | A new import: the 5 orders are created a second time (the tool is not idempotent; the consumer only protects against redelivered messages) |
| Import the CSV | Member | 403, nothing queued |

## Where to look in the dashboard

dash.cloudflare.com, account "marjan ahmed", Storage & databases, Queues. TODO (me): note what I saw.

- `learn-mcp-step-12-order-imports`: metrics (messages delivered, backlog), settings (the consumer `learn-mcp-step-12`, batch size, retries, dead-letter queue)
- `learn-mcp-step-12-order-imports-dlq`: stays at 0 unless the database was unreachable through every retry
- Workers & Pages, `learn-mcp-step-12`, Logs: `import_message` lines (outcome, attempts) and `import_message_retry` lines

## Looking ahead: file uploads

Today the CSV travels as text inside the tool call, so it passes through the model's context. That is why the limits are small (2,000 rows, 200 KB).

With MCP's File Uploads extension (an experimental draft, November 2026), it would work like this:

1. The tool would ask the client for a file instead of taking `csv` text. The server gives the client an upload target: a pre-signed URL to Cloudflare R2, under a key that starts with the company, `org:<orgId>:imports:<importId>.csv`, built by the tenant helper and never from tool input.
2. The client uploads the file straight to R2 over HTTPS, so the bytes never pass through the model.
3. The queue message would carry the R2 key instead of the rows. The consumer would read its slice from R2 after re-checking that the key starts with the envelope's company.
4. The limits could grow a lot, because the model's context is no longer the bottleneck. The batching, idempotency keys and status tool stay the same.

## Practice questions

- 1 B
- 2 D
- 3 A
- 4 C ✓
- 5 A ✗ (right: D)
- 6 B ✓
- 7 C ✗ (right: A)
- 8 D ✗ (right: C)
- 9 A ✗ (right: D)
- 10 A ✓
- 11 B ✓
- 12 A ✓
- 13 B ✓
- 14 A ✗ (right: D)
- 15 C ✓

Practice: 1 B, 2 D, 3 A, 4 C, 5 A, 6 B, 7 C, 8 D, 9 A, 10 A, 11 B, 12 A, 13 B, 14 A, 15 C (10/15; missed 5, 7, 8, 9, 14)

| Missed | Why the right answer is right | Domain | Read |
| --- | --- | --- | --- |
| 5 (D) | Background work takes the company from the tenant envelope of the verified request, never from the file | 7.2 Deterministic Guardrails and Least Privilege | [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/) |
| 7 (A) | Personal rules go in the local project settings, kept out of Git; CLAUDE.md is guidance, not a permission | 3.1 Claude Code Operation | [12.3](https://agentfactory.panaversity.org/building-ai-workers/agentic-coding/permissions-and-plan/) |
| 8 (C) | A file in tool arguments passes through the model's context, so keep a size limit and plan for file uploads | 6.1 Context Management | [17.3](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/errors-that-say-what-to-do-next/) |
| 9 (D) | A queue has one consumer, so a shared queue name lets one deployment take another's messages (why my queues have "step-12" in their names) | 2.3 Configuration and SDLC Integration | [17.4](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/stateless-servers/) |
| 14 (D) | The consumer has no chat to show anything in, so failures are stored and reported through a tool (`get_import_status`) | 8.1 Tool Design and Response Shaping | [17.3](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/errors-that-say-what-to-do-next/) |

## Reflection

- What I learned: learned what is queues and it helps us to upload bulk of items in a few seconds by cloudflare queues as it works in asynchronous way and upload the data nad by using `query()` helper it consumes it and show using the import_status (and log in the neon db)
- What was hard and how I got past it: the hard part was that hyperdrive config limit was 10 in a free plan and it was full. So, I had to create a new account of cloudflare and got everything from 0
- What I will learn next on my own: I will learn about the real life usecases of this component of Cloudflare Infra
