# Step 20 notes

**Live MCP URL:** https://stockroom-sales.marjan-ahmed.workers.dev/mcp

The Worker was renamed from `learn-mcp-step-20` to `stockroom-sales` on 2026-12-19, so the old step 20 address no longer answers. Claude's directory had rejected it as looking like a test system.

**Website:** https://stockroom-sales.pages.dev

Stockroom's sales assistant now has plans and limits. Free, Pro ($29 a month) and Team ($99 a month) are stored in Neon. Each company's monthly calls, reports and imported rows are counted in a Durable Object named `org:<orgId>` and checked at the start of every tool call. An admin upgrades through Stripe Checkout in test mode, and **only Stripe's webhook changes a plan**. `get_my_plan` and its widget show the plan and usage. `DISTRIBUTION.md` prepares the Claude and ChatGPT directory submissions (submitted to Claude's directory, which asked for changes; see below). The widgets run on Preact's React-compatible runtime.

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
- `test/plain-descriptions.test.ts`: no tool, parameter or result description names another tool or instructs the model.
- `test/widget-limits.test.ts`: the widget pages stay under 1.9 MB together and carry no payment form or checkout wording.

: the result of `npm test` on the whole suite, run in your own terminal.

## Deploy it

Claude runs the `cf` commands and I approve each one. The Stripe secrets are the exception: I run these two myself in my terminal and paste the value at the prompt.

```
npx cf workers secrets update STRIPE_SECRET_KEY
npx cf workers secrets update STRIPE_WEBHOOK_SECRET
```

`STRIPE_SECRET_KEY` is a **restricted** test key (write Checkout Sessions and the customer portal, read Subscriptions). `STRIPE_WEBHOOK_SECRET` is the signing secret of the Stripe webhook destination for `/stripe/webhook`, with the four events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.updated` and `customer.subscription.deleted`.

Latest deploy: version `e4b56f65-d1f4-41b4-8103-94a033b45ed0`, 2026-12-19.

## How it is built

- `db/neon/0021_billing_plans.sql` adds `plans`, `company_plans`, `checkout_sessions` and `stripe_events`, plus two narrow lookups that return only a company ID (so the webhook can find the company without a signed-in user).
- `src/billing/stripe.ts` is the only file that imports the Stripe package (architecture rule R3c). `checkout.ts` makes the links, `webhook.ts` applies plan changes, `plans.ts` reads and writes them.
- `src/billing/usage.ts` is the `CompanyUsage` Durable Object. It decides one request at a time, so concurrent calls can't pass the limit.
- `src/billing/enforce.ts` is `planCheck`, called from `limitAndAudit` in `src/server.ts` after the rate limits. `get_my_plan` and `upgrade_plan` are exempt.
- `src/tools/upgrade-plan.ts` returns `input_required` with a URL-mode elicitation to Stripe's page, sealed with the step 16 `requestState`. A client without URL elicitation gets the plain link.
- `src/billing/spend-confirm.ts` asks first when a report or an import would use 5% or more of the month.
- `src/billing/runtime.ts` re-checks the plan before each import message, and before each report page, the save and the publish.
- `src/tools/get-my-plan.ts` and `widgets/plan-usage/` show plan and usage, with no checkout inside the widget.

## Website

https://stockroom-sales.pages.dev is Stockroom's public site, which both directories ask for. It is plain HTML and CSS in `site/`, with no server and no build step, hosted free on Cloudflare Pages (project `stockroom-sales`).

| Page | What it covers |
| --- | --- |
| [Home](https://stockroom-sales.pages.dev/) | What you can ask from the chat, how each company's data stays its own, and how to start |
| [Docs](https://stockroom-sales.pages.dev/docs) | How to connect, what to ask, who can do what, the monthly allowance and how to disconnect |
| [Support](https://stockroom-sales.pages.dev/support) | How to get help, what to put in the message and common questions |
| [Privacy](https://stockroom-sales.pages.dev/privacy) | What is collected, why, who receives it, where it is stored and for how long |
| [Terms](https://stockroom-sales.pages.dev/terms) | Accounts and roles, acceptable use, plans and payment, liability |

The pages carry the Stockroom "S" logo and my name, linked to https://marjanahmed.vercel.app, and follow the reader's light or dark setting. The listing icon is served from `/assets/icon-512.png`.

**Updating it:** edit the files in `site/`, then upload the folder in the Cloudflare dashboard (Workers & Pages, `stockroom-sales`, Create deployment). `cf pages deploy` doesn't support this kind of project.

**Before real customers:** have a lawyer read the privacy policy and terms. The retention periods they state are a promise: the server does not yet delete audit records by itself.

## Directory listing

- **Public pages:** see Website below.
- **Claude:** published. The listing is live at https://claude.ai/directory/stockroom-sales. It was rejected twice first (the widget pages were over 2 MB, then the server address looked like a test system), so I rebuilt the widgets on Preact, made the tool descriptions plain, renamed the server to `stockroom-sales` and resubmitted. The manage page shows Submitted, Approved and Published, and edits go through review again before they replace the listing (see `claude-directory-manage.png`).
- **Tool descriptions:** Claude's policy allows no instructions to the model in them, so they now only say what each tool does, what it needs and its limits. The step 2 style routing text ("use X instead of Y") is gone. I have not re-run the tool-choice checks since.
- **Reviewer account:** a separate company with sample data (13 customers, 10 products, 405 orders). Its Pro plan still has to be bought with a test card.
- **ChatGPT:** not submitted. It needs a version with no upgrade tool or checkout link, the `/.well-known/openai-apps-challenge` route and the widget `domain` setting.

## Things worth knowing

- Free has no reports and no imports, so every test company is created on the Team plan unless a test asks for Free.
- A failed card keeps the plan until Stripe ends the subscription. Refunds and disputes don't change a plan yet, and need handling before real money.
- The tests' stand-in for a Workflow step loses the "refused" label, so those tests accept "refused" or "failed". I have not seen it on a deployed Workflow yet.
- The current build must not go into ChatGPT's plugin directory: OpenAI's guideline 5.1 forbids showing plans or linking to checkout. `DISTRIBUTION.md` section 5 plans a `limits_only` setting for a separate ChatGPT Worker. It is not built.
- Tenant isolation: plans, usage and limits are per company. The company comes only from the verified token, and the counter's name is built from it with `companyObjectName`, so no input can pick another company's counter. The webhook finds the company from a stored record, never from event metadata, and sets the tenant before it writes. : which cross-tenant suite proves this for you, in your own words.

## Manual check

Both checks were run on 2026-12-18, before the description and widget changes of 2026-12-19.

- **claude.ai:** on Free, a yearly report was refused and the reply gave a Stripe test checkout link. After paying, `get_my_plan` showed Pro with 5,000 calls and 20 reports.
- **ChatGPT:** `get_my_plan` showed Pro and the usage shared with Claude, and a report asked me to type `2025` to confirm because it uses 5% of the month.

## Screenshots

- `claude.png`: the Free plan, a report refused at the limit with a checkout link, then the Pro plan and a published 2025 report. The report shows 0 orders because the sample data was not loaded yet.
- `chatgpt.png`: the Pro plan and usage, the 5% confirmation for a report, and the 405 sample orders.
- `stripe-checkout.png` and `billing-done.png`: Stripe's test-mode checkout page and the page shown after paying.
- `claude-directory-manage.png`: the Stockroom Sales manage page in Claude's directory, status Published, with Submitted, Approved and Published ticked.

## Practice questions

Practice: (write your answers here before opening the key, for example `1 B, 2 D, ...`)
- 1 D
- 2 B
- 3 A
- 4 C
- 5 B
- 6 A
- 7 C
- 8 C
- 9 B
- 10 C
- 11 B
- 12 D
- 13 C
- 14 C
- 15 B

Score: 9 of 15, marked against the key in the step README.

| Q | Mine | Right | Why | Read again |
| --- | --- | --- | --- | --- |
| 8 | C | D | A server for one company's staff is a custom connector behind their sign-in. A secret URL is not security. | [17.5 When is a connector worth writing?](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/built-in-custom-skill-or-connector/) |
| 9 | B | D | Use a test-mode key at project scope and approve every write. A live key, even read-only, exposes real customers. | [16.9 Installing is a trust decision](https://agentfactory.panaversity.org/building-ai-workers/skills-and-plugins/installing-is-a-trust-decision/) |
| 10 | C | A | Limits start from what each call costs, so usage stays within the price. | [17.9 How do you charge for a connector?](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/charging-for-a-connector/) |
| 11 | B | C | At the limit, say what it is, when it resets and where to upgrade. Don't run it anyway. | [17.9 How do you charge for a connector?](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/charging-for-a-connector/) |
| 12 | D | B | Stripe signs the exact bytes, so verify the raw body before parsing it. | [17.9 How do you charge for a connector?](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/charging-for-a-connector/) |
| 13 | C | D | The stored plan follows Stripe's subscription webhooks, not a tool the customer calls. | [20.15 Where does the check of who has paid go?](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/how-the-pieces-fit/#where-does-the-check-of-who-has-paid-go) |

## Reflection

(Three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own.)

- **What you learned**: I learned how to add billing and usage for our tool to get paid for it, just like how claude and many other big orginizations follows and earn from this model.
- **What was hard and how you got past it**: The hard part was to submit the application successfully in claude directory and list it, but unable to do it, as it takes automatic reviews so I failed to make sure it breaks no rules. But it will open tomorrow, I will analyze and debug if anything fails. It failed mainly because the tool description, then it says it should be in live and prod ready, but because of the mcp url prefix: learn-mcp-step-20 I changed it to stockroom-sales
- **What you will learn next on your own**: I will learn how to do marketing of our connector and list on multiple platforms and bring real clients



