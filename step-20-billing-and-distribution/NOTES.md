# Step 20 notes

**Live MCP URL:** TODO(me): paste it after the deploy, for example https://learn-mcp-step-20.marjan-ahmed.workers.dev/mcp

Stockroom's sales assistant now has plans and limits. Free, Pro ($29 a month) and Team ($99 a month) are stored in Neon. Each company's monthly calls, reports and imported rows are counted in a Durable Object named `org:<orgId>` and checked at the start of every tool call. An admin upgrades through Stripe Checkout in test mode, and **only Stripe's webhook changes a plan**. `get_my_plan` and its widget show the plan and usage. `DISTRIBUTION.md` prepares the Claude and ChatGPT directory submissions (nothing was submitted).

## Plans

| Plan | Price | Calls a month | Reports | Imported rows |
| --- | --- | --- | --- | --- |
| Free | $0 | 200 | 0 | 0 |
| Pro | $29 | 5,000 | 20 | 20,000 |
| Team | $99 | 25,000 | 100 | 100,000 |

An enterprise company's plan is its contract and is not counted.

## Run it locally

From this folder:

```
npm install
npm run dev
```

The server listens on http://localhost:8787/mcp. Stripe values go in the git-ignored `.dev.vars` (test keys only; the server refuses a live key). `.env.stripe` holds the one-time setup key for `npm run stripe:setup` and is also git-ignored.

## Test it

```
npm run typecheck
npm test
```

The billing tests talk to the real Neon `step-20` branch, with a stand-in for Stripe's network calls:

- `test/billing.test.ts` (13): a member can't upgrade, a session for company A can't change company B (even with B in its metadata), a repeated event applies once, an older event can't undo a newer one, a failed delivery can be retried, and the connector role can't edit plans.
- `test/usage.test.ts` (17): counting, the limit message for an admin and for a member, Free has no reports or imports, the 5% confirmation, the URL-mode upgrade and its fallback.
- `test/billing-limits.test.ts` (6): twenty calls at once at 190 of 200 used (10 run, 10 are refused, the count ends at 200), and a cancellation during an import, during a report and while a report waits for approval, each with a twin showing the same work finishes when the plan is still in place.

TODO(me): the result of `npm test` on the whole suite, run in your own terminal.

## Deploy it

Claude runs the `cf` commands and I approve each one. The Stripe secrets are the exception: I run these two myself in my terminal and paste the value at the prompt.

```
npx cf workers secrets update STRIPE_SECRET_KEY
npx cf workers secrets update STRIPE_WEBHOOK_SECRET
```

`STRIPE_SECRET_KEY` is a **restricted** test key (write Checkout Sessions and the customer portal, read Subscriptions). `STRIPE_WEBHOOK_SECRET` is the signing secret of the Stripe webhook destination for `/stripe/webhook`, with the four events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.updated` and `customer.subscription.deleted`.

TODO(me): the Worker version ID and date of the deploy.

## How it is built

- `db/neon/0021_billing_plans.sql` adds `plans`, `company_plans`, `checkout_sessions` and `stripe_events`, plus two narrow lookups that return only a company ID (so the webhook can find the company without a signed-in user).
- `src/billing/stripe.ts` is the only file that imports the Stripe package (architecture rule R3c). `checkout.ts` makes the links, `webhook.ts` applies plan changes, `plans.ts` reads and writes them.
- `src/billing/usage.ts` is the `CompanyUsage` Durable Object. It decides one request at a time, so concurrent calls can't pass the limit.
- `src/billing/enforce.ts` is `planCheck`, called from `limitAndAudit` in `src/server.ts` after the rate limits. `get_my_plan` and `upgrade_plan` are exempt.
- `src/tools/upgrade-plan.ts` returns `input_required` with a URL-mode elicitation to Stripe's page, sealed with the step 16 `requestState`. A client without URL elicitation gets the plain link.
- `src/billing/spend-confirm.ts` asks first when a report or an import would use 5% or more of the month.
- `src/billing/runtime.ts` re-checks the plan before each import message, and before each report page, the save and the publish.
- `src/tools/get-my-plan.ts` and `widgets/plan-usage/` show plan and usage, with no checkout inside the widget.

## Things worth knowing

- Free has no reports and no imports, so every test company is created on the Team plan unless a test asks for Free.
- A failed card keeps the plan until Stripe ends the subscription. Refunds and disputes don't change a plan yet, and need handling before real money.
- The tests' stand-in for a Workflow step loses the "refused" label, so those tests accept "refused" or "failed". I have not seen it on a deployed Workflow yet.
- The current build must not go into ChatGPT's plugin directory: OpenAI's guideline 5.1 forbids showing plans or linking to checkout. `DISTRIBUTION.md` section 5 plans a `limits_only` setting for a separate ChatGPT Worker. It is not built.
- Tenant isolation: plans, usage and limits are per company. The company comes only from the verified token, and the counter's name is built from it with `companyObjectName`, so no input can pick another company's counter. The webhook finds the company from a stored record, never from event metadata, and sets the tenant before it writes. TODO(me): which cross-tenant suite proves this for you, in your own words.

## Manual check

TODO(me): Works in claude.ai or Claude Desktop: a test-mode purchase, hitting a limit, upgrading, and get_my_plan afterwards.
TODO(me): Works in ChatGPT: the same.

## Screenshots

- `claude.png`: TODO(me): what it shows (a usage limit being reached and get_my_plan after a test-mode upgrade).
- `chatgpt.png`: TODO(me): what it shows.

## Commits so far

TODO(me): paste your commit list from GitHub Desktop (History), with short hashes.

## Practice questions

Practice: (write your answers here before opening the key, for example `1 B, 2 D, ...`)
- 1 TODO(me)
- 2 TODO(me)
- 3 TODO(me)
- 4 TODO(me)
- 5 TODO(me)
- 6 TODO(me)
- 7 TODO(me)
- 8 TODO(me)
- 9 TODO(me)
- 10 TODO(me)
- 11 TODO(me)
- 12 TODO(me)
- 13 TODO(me)
- 14 TODO(me)
- 15 TODO(me)

Score: TODO(me) of 15. For each question I missed: the question number, my answer, the right one and the book section to read again.

## Try it yourself

Predict first and write your prediction down, then check it.

1. A Free company is at 199 of 200 calls. I call `list_orders` and then `get_my_plan`. Which one runs, what is the count afterwards, and what does a member see compared with an admin?
2. A company on Pro cancels in the customer portal. At what moment does its plan change, and what happens to an import queued before the cancel?
3. I open the Checkout link but don't pay, then ask Claude to upgrade again. Do I get a new Stripe session, and what does `get_my_plan` show?
4. Stripe sends the same `checkout.session.completed` event twice. How many times does the plan change, and where does the server remember the event?
5. A ChatGPT plugin may not show plans or link to checkout. Which two parts of this server break that rule, and what would `limits_only` remove?

## Reflection

(Three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own.)

TODO(me)
