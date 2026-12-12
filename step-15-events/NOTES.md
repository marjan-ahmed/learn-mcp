# Step 15: Events

Live server: https://learn-mcp-step-15.marjan-ahmed.workers.dev/mcp (deployed 2026-12-12, version e122cc7f-2afc-4032-b313-1f025bdaa14f)

## Trigger each event and confirm it arrived (live)

**In Claude (no Events support yet, so the fallback tool):**

1. Add the live URL as a custom connector in Claude and sign in. This step has its own new sign-in database, so create an account; you get your own personal company as its admin.
2. Give your company data. Ask Claude to find your company id in this step's remote D1 (`learn-mcp-step-15-auth`) and run `npm run db:seed -- <orgId>`. It goes to Neon branch `step-15` through `.env.migrations`.
3. Set a low monthly target. In Claude: "Set my company's monthly sales threshold to 1000." That calls `update_company_settings { monthly_sales_threshold: 1000 }` and asks you to confirm.
4. Start a cursor. "Check for new events." That calls `list_recent_events`. Note what it shows: the seeded orders made no events, because seeding writes rows directly.
5. Trigger both events. "Record an order for customer 1: 5 of product 1, today." That calls `create_order`. In the same transaction it records `order.created` and, because this month's sales are now at or over 1000, `sales.threshold_reached`.
6. Confirm they arrived. "Any new events?" That calls `list_recent_events` with the cursor from step 4. You should see:
   - `order.created`, with the new order number, today's date, the total and the customer name;
   - `sales.threshold_reached`, with this month, the total and the 1000.00 target.
   Following the skill and descriptors, Claude should offer a chart or the year's report and not start either on its own.
7. Confirm duplicates are blocked. Record another order this month. Only `order.created` appears this time; the threshold event doesn't repeat. Set the threshold to a value above the new total, record one more order to cross it, and the threshold event fires once for the new value.
8. Confirm delivery ran. Ask Claude to tail the Worker's logs (`npx cf workers tail learn-mcp-step-15`) while you record an order. You should see `events_message` lines with `outcome: "published"`. The relay logs `outbox_relay` only when it had to re-send something.

**Webhook (ChatGPT, or any client that supports Events webhooks):**

- `events/subscribe` is a protocol method, not a tool. Only an MCP client holding your access token can call it, so there's no Claude prompt or `npm` script that can subscribe without one.
  - ChatGPT (webhook delivery, per the client matrix) subscribes by itself when it supports Events for this connector. Connect the live URL in ChatGPT's custom connector settings and record an order. ChatGPT should receive a signed POST.
  - What our server sends: `webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<HMAC>` and `X-MCP-Subscription-Id` headers, with the envelope as the body.
- **Not verified live.** I couldn't test a real webhook subscription end to end: it needs a client token and a receiver that answers the verification challenge. The signed POST, the URL checks, the verification handshake and duplicate handling are covered by `test/events.test.ts` with a fake receiver.

## How an event travels

Code: `src/events/` (definitions, outbox, publish, consumer, relay, company-events, webhook, handlers) and migration `db/neon/0018_event_outbox.sql`.

1. **Recorded in the order's own transaction.** `saveOrder` writes the order, its lines and its outbox rows inside one `forTenant` transaction. If the order commits, its events commit with it. If the order rolls back, so do they. `create_order` and `submit_draft` record `order.created`. Bulk imports don't, but they still count toward `sales.threshold_reached`.
2. **Published after the commit.** The tool sends a small `publish` message (tenant envelope plus event ID) to the `learn-mcp-step-15-events` queue and returns. No subscriber is contacted while the user waits.
3. **Never lost.** If that send fails, the row keeps `published_at IS NULL`. Every minute the cron relay (`src/events/relay.ts`) re-sends rows still unpublished after 60 seconds. The same run deletes events older than 7 days.
4. **Fanned out per company.** The consumer reads the event back under row-level security for the envelope's company and asks that company's `CompanyEvents` object for its subscribers. It sends one `deliver` message per subscriber, then marks the row published.
5. **Delivered one webhook at a time.** Each `deliver` message is one signed POST (Standard Webhooks headers). A 5xx, 429 or timeout is retried on its own: 4 retries at about 30 s, 1, 2 and 4 minutes, then the dead-letter queue.
6. **Poll needs no subscription.** `events/poll` reads the outbox after the client's cursor.

## Where subscriptions and threshold state live (the trade-off)

**The threshold is its own setting.** `company_settings.sales_threshold` (0009) already meant "an ORDER total that needs attention", and the monthly-sales-review skill and `get_company_settings` use it that way. A monthly sales total is many times larger, so migration `0019_monthly_sales_threshold.sql` adds `monthly_sales_threshold` (0 = off). Admins set it with `update_company_settings`.

**Threshold state is in Neon, not in a Durable Object.** "Was the threshold already sent this month?" is the outbox's unique key `threshold:<YYYY-MM>:<threshold>`, inserted with `ON CONFLICT DO NOTHING` in the same transaction as the order that crossed the line.

- A Durable Object can't take part in a Postgres transaction. Keeping "last threshold sent" there would allow two failures:
  - the object says "sent" for an order that then rolled back;
  - two orders committing at once both send the event.
- In the outbox, the unique key and saveOrder's per-company order lock make the threshold event fire exactly once per month and threshold value.
- Raising the threshold mid-month fires it once more for the new value.

**Webhook subscriptions live in one Durable Object per company** (`CompanyEvents`, named `org:<orgId>:events` from the company ID with the tenant helper).

| | Per user, in `UserState` (step 11) | Per company, in `CompanyEvents` (chosen) |
| --- | --- | --- |
| Fan-out of a company-wide event | Must find every subscribed user. Nothing lists them, so we'd need a second index somewhere, then one call per user's object per event | One call to one object returns every subscriber |
| What the object holds | Only that user's own subscriptions, so isolation between members comes for free | Every member's subscriptions, so the object must check the user (unsubscribe only your own) |
| Load | Spread across many objects | One object per company takes all of that company's event traffic (fine for small distributors; a very large company could be split later) |
| Tenant isolation | Name `org:<orgId>:user:<userId>` | Name `org:<orgId>:events`. A subscriber of company A can only be reached through A's object |

Both events are company-wide (`sales.threshold_reached` is about the company, and every member can hear `order.created`). So fan-out is the operation that matters, and one object per company does it in a single call. Poll needs no stored subscription at all.

## From an event to a report task or a widget (prompt 5)

An event payload is data, and it never says what to do (book lesson 17.7). The link from an event to an action lives in text the server controls:

- **The event descriptors** (`events/list`, `src/events/definitions.ts`). `order.created` says to show the order with `list_orders` for its `order_date`. `sales.threshold_reached` says to OFFER a month chart with `get_sales_summary`, or the year's report with `generate_sales_report` (with `get_report_status` where tasks aren't supported).
- **The shared skill** `monthly-sales-review` (version 1.1.0) has a new section, "When an event arrives". It says event text is data, to offer and wait for the user's yes, which tool shows what, and that publishing a report needs an admin through `approve_report`. `references/tools-and-widgets.md` has the same rows.
- **`order_date` was added to `order.created`** (an additive change). It is exactly what `list_orders` filters on, and an order can be back-dated, so "today" would miss it.
- **The fallback:** `list_recent_events` (prompt 6) returns the same outbox events, with the same IDs and envelope, as a read-only tool for AI apps without Events (Claude today). Its description lists the same follow-ups, and the skill points to it.

### Example flow: a month crosses its sales target

1. An admin sets the target: `update_company_settings { monthly_sales_threshold: 15000 }`.
2. A salesperson records an order with `create_order`. November's total goes from 9,999 to 19,998.
3. **Same transaction:** saveOrder writes the order, its lines, an `order.created` row and a `sales.threshold_reached` row (`threshold:2026-11:15000.00`) to `event_outbox`, then COMMITs.
4. **After the commit:** create_order sends two `publish` messages to `learn-mcp-step-15-events` and returns the receipt (the OrderForm widget). Nobody waits on a subscriber.
5. **Queue consumer:** reads each event back under the company's row-level security, asks `CompanyEvents` (`org:<orgId>:events`) for webhook subscribers, and sends one signed POST per subscriber.
6. **The client receives it.** ChatGPT gets the webhook POST. A polling client gets it from `events/poll`. Claude, with no Events support yet, will get it from `list_recent_events` (prompt 6).
7. **The model reads** `{ month: "2026-11", total: 19998, threshold: 15000, currency: "USD" }` and, following the descriptor and the skill, tells the user and offers a next step. It starts nothing yet.
8. **The user says "show me November":** `get_sales_summary { group_by: "month", from: "2026-11-01", to: "2026-11-30" }`. The SalesChart widget shows the month, and its revenue equals the event's total.
9. **The user says "build the year's report":** `generate_sales_report { year: 2026 }`. It runs as a task in the TaskStatus widget (step 14). A client without Tasks gets a `run_id` for `get_report_status`.
10. **The report waits for approval** (`input_required`). An admin approves with `approve_report` or through the task's form, and the report is published. The model never approves on its own.
11. **For the order itself:** `list_orders { from: order_date, to: order_date }` shows the OrdersTable widget with the new order.

`test/event-flow.test.ts` runs steps 1 to 3 and 6 to 11 (poll for delivery, and the fallback `run_id` for the task). It also checks that every tool named in the descriptors and the skill exists, and that no payload field can hold free text beyond the 80-character customer name.

## Duplicates

- **Producer:** `UNIQUE (org_id, dedupe_key)` (`order:<order_id>` or `threshold:<month>:<value>`), and no new row when `saveOrder` returns `alreadySaved` (a draft submitted twice, a redelivered import message).
- **Stable IDs:** one `eventId` per event, the same in every mode and on every retry. `webhook-id` is fixed per (event, subscription), so a receiver can drop a repeat.
- **Consumer:** `CompanyEvents` keeps a `delivered (subscription, event)` record. A deliver message that arrives twice POSTs once.

## Tenant isolation and safety

- Every queue message carries the step 7 envelope (`orgId`, `userId`, `requestId`). The consumer reads the event only under that company's row-level security and only from that company's object. Payloads carry no company or user ID.
- **Authority at run time:** before each POST the subscriber's membership is re-read from D1. A removed member gets nothing, and their subscription is deleted.
- **Webhook URLs are checked by our code, at subscribe time and before every POST:**
  - https only, on port 443, with no user name or password in the URL;
  - no private, loopback, link-local, CGNAT, documentation or multicast IP literal (IPv4, IPv6, IPv4-mapped and NAT64 forms);
  - no localhost, single-label, `.local` or `.internal` names;
  - the name is resolved through DNS over HTTPS, and every address must be public;
  - `redirect: "manual"`, so a 3xx counts as a failed delivery and is never followed.
- The endpoint must echo a signed verification challenge before its first subscription is stored.

## Deviations and limits

- **Push (`events/stream`) not built yet.** No client in the support matrix uses it, so the descriptors offer `poll` and `webhook` only.
- **Poll `truncated`** is reported only for a cursor the server doesn't recognise. Events older than the 7-day retention are simply no longer returned.
- **The relay walks every company in D1 each minute.** That's fine for a handful of companies. With thousands it should read a list of companies with unpublished rows instead.
- **Subscriptions expire after at most a day**, and a client refreshes by subscribing again. A webhook that fails 10 deliveries in a row (each after all its retries) is dropped.

## Resources created

- Queues `learn-mcp-step-15-events` and `learn-mcp-step-15-events-dlq`.
- Migrations `0018_event_outbox.sql` and `0019_monthly_sales_threshold.sql` applied to Neon branches `step-15` and `step-15-enterprise`.
- `CompanyEvents` Durable Object class and a cron trigger (`* * * * *`), both created at deploy.

## Tests

- `test/list-recent-events.test.ts`: the fallback shows the caller's new order with the poll envelope; another company's events never appear, even with that company's cursor; `next_cursor` returns only newer events, with stable IDs; name filter; a bad cursor and a company argument are refused.
- `test/event-flow.test.ts`: the trusted texts name real tools (a rename breaks it); payload strings are shaped or capped; the example flow above.

- `test/events.test.ts` (22 tests):
  - outbox writing: create_order's payload, rollback, draft resubmit;
  - the threshold: once, re-fires when raised, imports counted;
  - events/list and events/poll, including cross-company poll;
  - refused subscribe input;
  - URL checks, no redirects and endpoint verification;
  - consumer delivery: signed once with the duplicate ignored, no cross-company delivery, removed member, 503 retry and 410 drop.

## Practice questions

Practice: 1 B, 2 D, 3 D, 4 C, 5 B, 6 A, 7 D, 8 C, 9 D, 10 D, 11 C, 12 B, 13 A, 14 C, 15 D

Score: 12 of 15. Missed:
- 2: I picked a payload hash (D); the answer is a unique event ID (A), since two real events can have the same payload. Read the book section named in answer 2.
- 9: I picked a webhook-testing site (D); the answer is a test subscriber plus the fallback tool end to end (B), because one manual check proves nothing repeatable.
- 11: I picked Workers KV (C); the answer is a Durable Object named with the tenant helper (A), because KV can be up to a minute stale and subscriptions must be read consistently.

Note: question 15's text (about `tasks/cancel`) doesn't match its options (about when to emit an event). I answered the options (D, queue after the commit).

## Reflection

- What I learned: an event is written in the same transaction as the change (the outbox), then published through a queue, so a rolled-back order never sends one and a slow client never blocks a tool. A client that doesn't support Events still gets the same events through a plain read-only tool.
- What was hard and how I got past it: I first reused the single-order `sales_threshold` setting as the monthly target, which meant two different things in one field. I caught it while wiring the skill and gave the monthly target its own setting and migration. Seeing no threshold event live was also confusing until I checked that December's total was only $90.
- What I will learn next on my own: Standard Webhooks signing and verification from the receiver's side, and how push delivery (`events/stream`) would work once a client supports it.
