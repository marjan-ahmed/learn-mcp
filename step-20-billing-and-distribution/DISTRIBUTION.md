# DISTRIBUTION.md: listing Stockroom's sales assistant in Claude and ChatGPT

Status: **draft, nothing submitted.** This step only prepares the submissions (step 20, prompt 6). The server is not deployed yet (prompt 7), so every "Done" below is something checked in the code or the tests, and every "Needs you" is a decision, an account or a file that only you can supply.

Sources read for this file, all on 18 December 2026:

- Claude: [Submit a connector to the directory](https://claude.com/docs/connectors/building/submission) and the [Connector pre-submission checklist](https://claude.com/docs/connectors/building/review-criteria) (these are Claude's review criteria).
- The repo's own `.claude/skills/build-mcp-app/references/directory-checklist.md`.
- OpenAI: [Upload and submit your plugin](https://developers.openai.com/plugins/deploy/submission) and the [Plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines).

Both directories change often. Reread the two Claude pages and the two OpenAI pages the day you submit, because this file is a snapshot.

Placeholders in `[SQUARE BRACKETS]` are things only you know. Nothing here is legal advice: have a lawyer read the privacy policy and the terms before you publish them.

---

## 1. The two submissions are different things

| | Claude | ChatGPT |
| --- | --- | --- |
| What you submit | The server itself (a remote MCP server or MCP App) | A **plugin package**: a ZIP with `plugin.json`, icons and an `mcp.json` pointing at the server |
| Where | Developer portal, `claude.ai/directory/manage`, then **Submit new**, then **MCP connector** | OpenAI developer dashboard, **Plugins**, then **Upload new or existing plugin** |
| Who can submit | Any paid Claude plan | Organization owner, or a member with Apps Management Write, with business or individual verification complete |
| Review | Automatic scan, listed as **Community** by default; a person may escalate to **Verified** and email you for test access | Automated checks, then a review team with your test cases, credentials and a video |
| Billing rules | Directory terms, policy and the checklist below | **Plugin guidelines 5.1: no plans, no upgrade promotion, no checkout links** (section 5 of this file) |

Because the billing rules are so different, **the ChatGPT listing should point at its own deployment** of the same code with the upgrade features switched off (section 5). The Claude listing keeps them.

---

## 2. Claude Connectors Directory: completed checklist

`Done` = checked in this repo and covered by a test or a file. `Needs you` = your decision or account. `Blocked` = cannot be done until something else exists (usually the deploy in prompt 7).

### 2.1 Pre-submission checklist (from the submission page)

| Item | Status | Evidence or what is left |
| --- | --- | --- |
| Remote server reachable over HTTPS | Blocked | `https://learn-mcp-step-20.marjan-ahmed.workers.dev/mcp` exists only after prompt 7 |
| Auth works for Claude's client (OAuth 2.0 for tools that act on a user's account) | Done | Better Auth OAuth with CIMD, audience-bound tokens, per-tool scopes (`test/auth.test.ts`, `test/scope.test.ts`). Dynamic Client Registration is off on purpose |
| Every tool has a `title` and a `readOnlyHint` or `destructiveHint` | Done | `test/annotations.test.ts` checks every tool, and `upgrade_plan` and `get_my_plan` are in it |
| Tested in Claude as a custom connector, every tool called from a conversation | Needs you | Prompt 7 does this. The portal's **Test & launch** step asks you to confirm it |
| Listing materials: documentation URL, privacy policy URL, support contact, icon, MCP App screenshots | Needs you | Drafts of the policy are in section 6 and the terms in section 7. Screenshots in section 9. No icon exists yet |
| Account can submit (paid Claude plan) | Needs you | Check yours |
| If a plugin points at this server, submit the server anyway | Not applicable | No Claude plugin is planned |

### 2.2 Review criteria (what reviewers test)

| Criterion | Status | Notes |
| --- | --- | --- |
| Read and write are separate tools (no catch-all `api_request` with a method parameter) | Done | Every tool does one thing: for example `find_products` reads, `create_order` writes. There is no tool that takes an HTTP method |
| Freeform query tools name the API they call | Not applicable | No tool builds a free path, query or body for another API. `answer_business_question` answers one of ten named questions and never accepts SQL |
| Annotations on every tool, with a title | Done | As above. `openWorldHint` is `false` for everything except `upgrade_plan`, which reaches Stripe |
| Tool names are 64 characters or fewer | Done, no test | The longest are around 22 characters (`generate_sales_report`). **Add a one-line check to `test/annotations.test.ts`** so a later tool cannot break this |
| Descriptions are narrow, accurate and match behaviour | Needs you | Read all 31 once with the reviewer's eye. They were written for the model, and several tell it which of *this server's* tools to use instead (for example `answer_business_question` says slow-moving products "go on show_sales_dashboard"). That is routing inside your own server, not the "interfere with other tools" the criteria forbid, but it is the kind of sentence a reviewer reads twice, so be ready to explain it |
| No prompt-injection patterns in descriptions | Done | `test/injection.test.ts` and the SECURITY.md R1 work cover untrusted text reaching the model. I did not run a separate check of the descriptions against Claude's list of banned patterns, which is why the row above says to read them yourself |
| Valid parameters give a successful response; errors are specific, not "Internal Server Error" | Done | Refusals and errors are written to be recoverable (plan limits, confirmations, input validation: `test/input-validation.test.ts`, `test/usage.test.ts`) |
| Responses are a reasonable size | Done | Lists are paginated and summarised (steps 6 and 17) |
| No collection of conversation data beyond the tool's need; no reading of memory, chat history or user files | Done | No tool asks for any of these. State this in the privacy policy |
| Calls your own first-party API; the server domain matches your service | **Needs you (soft)** | Claude's page says the domain **should** match your service. It does not say a purchased domain is required, and OpenAI's page only needs the verification token on the MCP hostname itself. The server is on `workers.dev` today; a reviewer may still ask for your own domain, which is a decision to make only if they do (re-checked 2026-12-18) |
| Unsupported use cases: moving money or crypto; generating images, video or audio | Done, with a caution | The server moves no money. `upgrade_plan` only opens Stripe's page for the customer's own subscription. See the compliance step below |
| Allowed link URIs (optional) | Needs you | You can list only origins you own. Stripe's `checkout.stripe.com` is not yours, so the Checkout link will keep asking users to confirm before it opens. That is fine. If you later serve the post-payment pages from your own domain, list that one |
| Public documentation by your publish date | Needs you | A help-centre page or blog post is enough. Section 8's reviewer notes can seed it |

### 2.3 What the portal asks for, step by step

| Portal step | What to enter |
| --- | --- |
| 1 Connection | The `https://…/mcp` URL |
| 2 Tools | Synced automatically. Fix any "missing title or annotation" flag on the server, not in the portal |
| 3 Listing | Name (100 characters or fewer), one-line summary (200 or fewer), description (2,000 or fewer), one to five categories, documentation URL, privacy policy URL, support contact, icon, URL slug (**permanent once published**). Draft texts below |
| 4 Use cases | Primary use cases; what a user needs first (**a Stockroom company account, and a paid plan for reports and imports**); that it **reads and writes** data |
| 5 Company | Company name and website, a review contact |
| 6 Authentication | Required; OAuth 2.0 with CIMD |
| 7 Data handling | The API is your own (first party). It does not handle personal health data and has no sponsored content |
| 8 Test & launch | Confirm you ran every tool. Do **not** put credentials in the portal; a Verified reviewer asks for test access by email (section 8) |
| 9 Compliance | Seven acknowledgments, all required (below) |
| 10 Review and submit | Read the quality warnings, which are shared with reviewers |

Draft listing text (edit freely):

- **Name:** Stockroom
- **One-liner (under 200 characters):** Ask about your distributor's orders, sales and customers, import orders from a CSV, and get approved monthly sales reports, all inside Claude.
- **Description:** Stockroom's sales assistant connects Claude to your company's own Stockroom data. Search products and customers, place and review orders, import a CSV of orders, see sales by product and customer in charts and a dashboard, and ask for a yearly sales report that waits for an admin's approval before it is published. Everything is scoped to the company you sign in to. Admins can invite and remove members. Reports, imports and a monthly call allowance depend on your company's plan, and the assistant tells you where you stand with the `get_my_plan` tool. You need a Stockroom company account to connect.

The seven compliance acknowledgments (guidelines, first-party API usage, financial transactions, AI media generation, prompt injection, conversation data collection, public documentation): you read each one and tick it yourself. Two need thought:

- **Financial transactions.** The server never moves money for the user and never holds money. `upgrade_plan` returns a link to Stripe's own page, where the customer pays Stockroom for Stockroom's subscription. Read the exact wording of that acknowledgment in the portal before ticking it. If you are unsure whether a link to your own subscription counts, ask `mcp-review@anthropic.com` before submitting. I could not read the portal's wording from here.
- **Conversation data.** The server stores tool arguments only as the audit log records them (names of arguments, not values; `test/audit-and-limits.test.ts`), and it reads nothing from the chat beyond the tool arguments Claude sends.

---

## 3. ChatGPT plugin directory: completed checklist

| Item | Status | Notes |
| --- | --- | --- |
| Verified publisher (individual or business) in the OpenAI dashboard | Needs you | Business verification is needed to publish under a company name |
| Plugin package ZIP with `plugin.json` (Agent Plugins) or `.codex-plugin/plugin.json` (Codex), icons, and a remote MCP server entry | Needs you | Template in section 4. Files do not exist yet |
| Exactly one remote MCP server, a stable public HTTPS URL | Blocked | The ChatGPT deployment of section 5 |
| `extensions["com.openai"].auth` set (`oauth`, with `authorizationUrl`, `tokenUrl`, `client.mode`; all HTTPS) | Needs you | Use `"mode": "cimd"`, because that is what the server supports (Dynamic Client Registration is off). Read the URLs from `/.well-known/oauth-authorization-server` on the deployed server |
| No API keys, fixed bearer tokens or server headers | Done | The server uses OAuth only |
| **Domain verification**: serve the portal's token as plain text at `https://<host>/.well-known/openai-apps-challenge` | **Missing in the code** | The server has no such route. It must return exactly the token, not JSON. Add it in a small, separate change once the portal gives you a token (the portal shows the token only after you start the connection) |
| Reviewer credentials (a dedicated demo account with sample data, no MFA, email code or magic link) | Needs you | Plan in section 8 |
| Five positive and three negative test cases, a video walkthrough, release notes | Needs you | Drafts of the test cases are in section 10. Run each against the test account before submitting |
| Privacy policy, terms, support URL, icons (light and dark), brand colours | Needs you | Drafts in sections 6 and 7 |
| Iframes explained (what each embedded page does, who controls its domain) | Done | The widgets are self-contained pages with a deny-all content security policy: no outside requests (`test/widgets.test.ts`) |
| Tool annotations explicit booleans for `readOnlyHint`, `destructiveHint` and `openWorldHint` | Done | `test/annotations.test.ts` |
| Plugin name does not append "MCP" or "Plugin"; no pricing or subscriptions in subtitles or descriptions (guideline 1.3) | Needs you | Name it "Stockroom". Keep every price and plan name out of the ChatGPT listing text |
| Works on desktop and mobile in ChatGPT | Needs you | Test the widgets on a phone during prompt 7 |
| Each tool works alone; nothing tells the model to call another plugin | Needs you | Descriptions mention only this server's own tools, but check each once (section 2.2) |

Plugin guideline 4.2 forbids collecting card numbers, passwords, MFA codes and similar. The server collects none: Stripe's own page takes the card on the Claude side, and the ChatGPT side has no payment flow at all.

---

## 4. ChatGPT package template (fill in, do not commit secrets)

Save as `plugin.json` at the ZIP root (Agent Plugins format). The `review` block imports your test cases (section 10).

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "stockroom",
  "version": "1.0.0",
  "description": "Ask about your company's orders, customers and sales, and import orders from a CSV.",
  "author": { "name": "[COMPANY NAME]", "email": "[SUPPORT EMAIL]", "url": "https://[YOUR DOMAIN]" },
  "homepage": "https://[YOUR DOMAIN]",
  "license": "[YOUR LICENSE]",
  "extensions": {
    "com.openai": {
      "interface": {
        "displayName": "Stockroom",
        "shortDescription": "Orders, customers and sales for your company",
        "longDescription": "Search products and customers, place and review orders, import a CSV of orders, and see sales in charts and a dashboard. Everything is limited to the company you sign in to.",
        "developerName": "[COMPANY NAME]",
        "category": "Productivity",
        "capabilities": ["Read sales data", "Create orders"],
        "websiteURL": "https://[YOUR DOMAIN]",
        "supportURL": "https://[YOUR DOMAIN]/support",
        "privacyPolicyURL": "https://[YOUR DOMAIN]/privacy",
        "termsOfServiceURL": "https://[YOUR DOMAIN]/terms",
        "defaultPrompt": [
          "Show me sales by product for last month.",
          "Which customers ordered the most this year?",
          "Import the orders in this CSV."
        ]
      }
    }
  }
}
```

Save as `mcp.json` at the ZIP root:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "stockroom": {
      "type": "streamable-http",
      "url": "https://[CHATGPT DEPLOYMENT HOST]/mcp",
      "extensions": {
        "com.openai": {
          "auth": {
            "type": "oauth",
            "authorizationUrl": "[from /.well-known/oauth-authorization-server]",
            "tokenUrl": "[from /.well-known/oauth-authorization-server]",
            "client": { "mode": "cimd" }
          }
        }
      }
    }
  }
}
```

The default prompts, name and descriptions above contain **no price, plan or subscription wording**, on purpose (guideline 1.3).

---

## 5. A setting for the ChatGPT listing: keep the limits, drop every upgrade

### 5.1 What OpenAI's guideline 5.1 says (read 18 December 2026)

- Plugins may not sell digital services, **including subscriptions, credits and freemium upsells**, directly or indirectly.
- Users may sign in to an **existing paid account** and use what it already includes.
- A plugin **must not display subscription plans, initiate new subscriptions or promote upgrades.**
- A plugin **may** explain that a feature is unavailable on the user's current plan, and may link to an **informational** page about plans, but **may not** link to checkout or to any page that starts an upgrade or purchase.
- Guideline 1.3: do not advertise pricing, subscriptions, free trials or promotions in names, subtitles or descriptions.

### 5.2 The setting (planned, not built)

One deployment variable, read once per request, with two values:

| `BILLING_UI` | Where used | Behaviour |
| --- | --- | --- |
| `full` (the default, today's behaviour) | The Claude listing and your own use | Everything built in prompts 3 and 4 |
| `limits_only` | The ChatGPT listing's own Worker | Limits are counted and enforced exactly the same. Everything that sells is removed (below) |

**Why a separate deployment and not a per-client switch.** Detecting ChatGPT from the client name the connection announces is a UX hint at best: a client can send any name, and the rule must hold for the listing, not for whoever claims to be ChatGPT. A separate Worker (for example `learn-mcp-step-20-chatgpt`) has its own URL, which is the only URL in the ChatGPT package. It shares the same database, so a company's plan and usage are the same wherever its people connect. The rule is then simply: this URL never sells.

**What `limits_only` changes:**

| Part | `full` | `limits_only` |
| --- | --- | --- |
| Plan check and usage counting on every call | On | **On, unchanged.** Limits still protect your costs |
| Message at a limit | Reset date, next plan's price, Stripe link for admins | Says the allowance for the month is used up, when it resets, and that **the company's Stockroom account owner manages the plan on Stockroom's own website**. No price, no plan name, no link. An optional plain link to an informational page about plans is allowed by 5.1, but leave it out unless Stockroom has such a page that has no upgrade button |
| `upgrade_plan` tool | Registered | **Not registered** (the tool does not exist, so the model cannot be tricked into calling it) |
| `get_my_plan` tool | Plan name, price, next plan, `can_upgrade` | Shows only the allowances (used, limit, reset date). **Drops the price, the next plan and `can_upgrade`.** Guideline 5.1 allows saying a feature is not on the user's current plan, so a message such as "reports are not part of this company's current plan" stays |
| Plan widget | Meters, no checkout | Meters only, with the plan name and "ask Claude to upgrade" text removed |
| Stripe webhook route `/stripe/webhook` | On | Still on in the shared database's webhook, but **the ChatGPT Worker does not need it**: Stripe sends events to the main deployment. Leave it off on the ChatGPT Worker so there is one handler |
| Tool descriptions | Mention plans and upgrading | Must not mention plans, prices or upgrading, because the reviewer reads descriptions (guideline 1.3, 6.1) |

**How a company gets a paid plan for ChatGPT users.** They buy on Stockroom's website or through Claude, where selling is allowed, and the plan is stored in Neon. A ChatGPT user then signs in to that existing paid account, which guideline 5.1 allows.

**What to build when you decide to** (not done; this is prompt-sized work):

1. Read `BILLING_UI` from `cloudflare.config.ts` (a text variable per Worker) and expose it through one helper, for example `billingUi(env)`.
2. In `src/server.ts`, skip `registerUpgradePlan` when it is `limits_only`.
3. In `src/billing/enforce.ts`, give `limitReached` and `get_my_plan` a branch for `limits_only` that builds the messages above.
4. In `src/ui` and the `plan-usage` widget, hide the plan name and the upgrade text.
5. Keep the tool descriptions for `limits_only` as a second list so no description mentions a plan.
6. Tests in `test/usage.test.ts`: with `limits_only` a refused call contains no `stripe.com`, no "$" and no plan name; `tools/list` has no `upgrade_plan`; `get_my_plan` has no `next_plan` and no `can_upgrade`; counting and refusing still work and a member and an admin see the same message.
7. A second `cloudflare.config.ts` environment (a second Worker name) that shares the Neon, D1 and Hyperdrive resources, plus a deploy script for it.

Open question for you: this assumes the **same Neon data** serves both Workers. If you would rather keep ChatGPT customers fully separate, that is a bigger design choice, and I would not decide it for you.

---

## 6. Privacy policy (draft)

> **Stockroom Privacy Policy**
> Last updated: [DATE]. Operator: [COMPANY NAME], [ADDRESS]. Contact: [PRIVACY EMAIL].
>
> **What this covers.** Stockroom's sales assistant is a service that lets people use Claude, ChatGPT and similar assistants to work with their company's sales data held by Stockroom. This policy explains what we collect, why, who receives it, how long we keep it and what controls you have.
>
> **What we collect.**
> - *Account data:* your name, email address and the company you belong to, your role in that company (admin or member), and a hashed password. If your company uses single sign-on, the identifier your identity provider sends us.
> - *Company business data:* the products, customers, orders, imports, reports, policy documents and playbook your company puts into Stockroom. This belongs to your company. It may include personal data about your company's customers, such as names and contact details.
> - *Billing data:* your company's plan, whether it is active, and Stripe's customer and subscription identifiers. **We never see or store payment card numbers.** Payment is taken on Stripe's own page.
> - *Usage counts:* how many tool calls, reports and imported rows your company has used this month, so we can apply the plan's limits.
> - *Audit records:* for each action the assistant takes for you, the time, who did it, which company, which tool, whether it succeeded, and the names (not the values) of the arguments used. We keep this so a company can see who changed what and so we can investigate misuse.
> - *Technical records:* request identifiers and error information in our operational logs. We do not put passwords, tokens or the content of your business data into logs.
>
> **What we do not collect.** We do not ask for payment card numbers, government identifiers, health data or passwords other than your Stockroom sign-in. We do not read your conversation history with Claude or ChatGPT: the assistant sends us only the arguments of the tool it is calling.
>
> **Why we use it.** To sign you in, to show you only your own company's data, to carry out the actions you ask for, to count and enforce plan limits, to take payment through Stripe, to keep the service secure, and to answer support requests.
>
> **Who receives it.** Our hosting and data providers act on our behalf: Cloudflare (hosting, sign-in database, background processing), Neon (database), Stripe (payments). If your company turns on an event webhook, event data goes to the address your admin chooses. We do not sell your data and we do not use it for advertising. [LIST ANY OTHER PROCESSOR YOU USE, FOR EXAMPLE AN EMAIL SENDER.]
>
> **Where it is stored.** [REGIONS YOU CHOOSE FOR NEON AND CLOUDFLARE.]
>
> **How long we keep it.** [DECIDE AND STATE EACH:] account data while your account is active and [N] days after; company business data until your company asks us to delete it or ends its contract, then [N] days; audit records for [N] months; billing records for [N] years, as tax law requires where you operate; operational logs for [N] days. *The code does not yet delete old audit records automatically; decide the period and build the clean-up before you publish these numbers.*
>
> **Your controls.** A company admin can remove members and export or delete the company's data by contacting [PRIVACY EMAIL]. You can ask for access to, correction of or deletion of your personal data at the same address. Depending on where you live, you may have further rights under laws such as the GDPR or CCPA, and you can complain to your local data protection authority. [ADD THE EXACT PROCESS AND THE RESPONSE TIME YOU WILL KEEP TO.]
>
> **Security.** Each company's data is separated by row-level security in the database, and the company is taken from your verified sign-in, never from what an assistant sends. [ADD WHAT YOU ARE WILLING TO PUBLISH FROM SECURITY.md.]
>
> **Children.** Stockroom is for businesses and is not directed at children under 13, and it is not meant for children under 18 to use for their own purposes.
>
> **Changes.** We will post changes here and update the date above. [ADD HOW YOU WILL TELL ADMINS ABOUT MATERIAL CHANGES.]

Everything in the "what we collect" list matches what the code does today (`SECURITY.md`, the audit log, `company_plans`, `CompanyUsage`). The retention numbers and regions are decisions, not facts, so they are placeholders. **Missing privacy-policy content is an immediate rejection on Claude's side for local connectors and a guideline 4.1 failure on OpenAI's side**, so do not publish until every bracket is filled.

---

## 7. Terms of service (draft)

> **Stockroom Terms of Service**
> Last updated: [DATE]. These terms are between [COMPANY NAME] ("Stockroom") and the company that signs up ("you").
>
> 1. **The service.** Stockroom lets you use AI assistants to work with your company's sales data. The assistants are provided by third parties (for example Anthropic and OpenAI) under their own terms, which you must follow.
> 2. **Accounts and roles.** You are responsible for who you invite and what role they hold. Admins can invite and remove members, change settings, approve reports and import data. Keep sign-in details secret.
> 3. **Your data.** You own your company's data. You give Stockroom permission to store and process it only to provide the service. You promise you have the right to put it into Stockroom, including any personal data about your customers.
> 4. **Acceptable use.** Do not use the service to break the law, to attack or probe it, to reach another company's data, to avoid a plan limit, or to send content that tries to take over the assistant. We may suspend an account that does.
> 5. **Plans and payment.** The Free plan and the paid plans (Pro, Team) have monthly allowances of tool calls, reports and imported rows, shown in the service and on our website. Paid plans renew monthly through Stripe until cancelled. You can cancel at any time; the plan then runs to the end of the period you have paid for, and then you are on the Free plan. [STATE YOUR REFUND POLICY.] [STATE HOW TAXES ARE HANDLED; IF YOU SELL TO US OR EU CUSTOMERS, STRIPE TAX REGISTRATION IS NEEDED.] Prices may change on [N] days' notice.
> 6. **Limits.** When a month's allowance is used up, the service refuses further calls of that kind until the month resets, and tells you when. We may change allowances on [N] days' notice.
> 7. **Availability and support.** We aim to keep the service available but do not promise it will never be interrupted. Support: [SUPPORT EMAIL], [RESPONSE TIME].
> 8. **AI output.** Assistants can be wrong. Check figures in reports and the effect of any order or import before relying on them. Stockroom is not responsible for decisions made on assistant output.
> 9. **Ending.** You can stop at any time. We may end or suspend the service for a breach of these terms. On ending, we delete your data after [N] days unless the law requires us to keep some of it.
> 10. **Liability.** [HAVE A LAWYER WRITE THE WARRANTY DISCLAIMER AND LIABILITY LIMIT FOR YOUR COUNTRY.]
> 11. **Governing law.** [YOUR LAW AND COURTS.]
> 12. **Contact.** [COMPANY NAME], [ADDRESS], [EMAIL].

For the **ChatGPT listing**, the terms page may describe plans (it is your website, not the plugin), but the plugin's own text, tools and messages may not (section 5).

---

## 8. Test account plan for reviewers

### 8.1 What each directory needs

- **Claude:** your own test access, shared **by email, only when a Verified review is escalated** and the reviewer asks. Never put credentials in the portal.
- **OpenAI:** a dedicated test account entered under **Review details**, with a login URL, workspace details and sign-in steps. It must work at once, with **no MFA, email or SMS code, magic link or private network**.

### 8.2 Accounts to create (on the deployed server, with real sign-up)

| Account | Role | Company | Plan | Purpose |
| --- | --- | --- | --- | --- |
| `reviewer-admin@[YOUR DOMAIN]` | admin | **Stockroom Review Co.** | Team | The positive test cases: orders, imports, reports, approvals, member management |
| `reviewer-member@[YOUR DOMAIN]` | member | Stockroom Review Co. | n/a | Negative cases: a member is refused admin actions |
| `reviewer-free-admin@[YOUR DOMAIN]` | admin | **Stockroom Review Free Co.** | Free | Shows the limit message and (Claude only) the upgrade link |

Rules for these accounts:

1. **One company per reviewer set, with the demo sample data**, so the questions in section 10 return real numbers. Copy the demo data into the new company with `npm run db:seed` (`scripts/seed-my-company.ts`; read it first to see which company it fills) and check the results by hand first.
2. **Passwords:** the reviewer passwords are secrets. Generate them yourself, store them in your password manager, enter them in the OpenAI portal or send them to Anthropic by email on request. **They must not be written into this file, the repo or a chat.** Use accounts that exist only for review.
3. **No second company.** Keep each reviewer in exactly one company so sign-in never stops at a company chooser step they were not told about (add the chooser to the written steps if you keep more than one).
4. **The Team plan for the review company** has to be set without a real subscription. Create the company's plan row with the owner connection (`.env.migrations`), exactly as the tests do, and write the SQL you ran in a private note. **Do not use a real card.** If you want the full Checkout journey tested, use a Stripe sandbox subscription on the Claude deployment, never on the ChatGPT one.
5. **Keep it alive.** Reviews can recur, so keep the accounts, data and plans in place, and tell reviewers if the sign-in steps change.
6. **Reset between reviews.** A review can create orders, imports and reports. Leave a script, or a note, to restore the sample data.
7. **Rotate or delete** these accounts after each review round if you use them for nothing else.

### 8.3 Written sign-in steps for the reviewer form

1. Open the connector in Claude (or the plugin in ChatGPT) and choose **Connect**.
2. On the Stockroom sign-in page, enter the reviewer email and password you were sent.
3. On the consent page, choose **Allow**. You are signed in to *Stockroom Review Co.* and the assistant can read and write that company's sample data.
4. Start with the prompts in the test cases. The sample data covers [FIRST ORDER DATE] to [LAST ORDER DATE].

---

## 9. Screenshots

### 9.1 What Claude requires (MCP Apps)

- **3 to 5 PNGs**, at least **1000 px wide**, any aspect ratio.
- **Cropped to the app response only**, with **no prompt text in the image**.
- Give the prompt for each image **separately** in the portal.
- No video or GIF. No separate mobile images.
- A Figma carousel template exists in the Anthropic MCP Apps community file.

### 9.2 The five shots to take (after prompt 7, on the deployed server, in the Review Co. company)

| # | Widget | Prompt to paste into the portal | What the crop must show |
| --- | --- | --- | --- |
| 1 | Sales dashboard (`show_sales_dashboard`) | "Show me a sales dashboard for last quarter." | The dashboard panels, in light mode |
| 2 | Sales chart (`get_sales_summary`) | "Chart revenue by product for last year." | The chart and its legend |
| 3 | Orders table (`list_orders`) | "List our ten most recent orders." | The table with real rows |
| 4 | Task status (`get_report_status`) | "Start the yearly sales report for [YEAR] and show me how it's going." | The progress card while the run is working |
| 5 | Plan and usage (`get_my_plan`) | "What plan are we on and how much of this month have we used?" | The meters, for the Team plan company |

Take each shot at **2x** device scale so it is sharp, then crop to the widget. Check both light and dark mode for contrast (the checklist asks for WCAG AA in both), and that nothing inside is cut off by the 500 px inline height limit. If a widget needs a scroll bar to be read, fix the widget before you take the shot.

The order form (`add_to_draft`, `view_draft`) is a sixth candidate. Use it instead of the plan page if you would rather not show a plan in the carousel.

### 9.3 ChatGPT images

OpenAI's package wants icons, not carousel shots: `icon.png` and `icon-dark.png` (composer icon), `logo.png` and `logo-dark.png`, plus brand colours. **Do not put plan or price screens in anything for ChatGPT.** Use shots 1 to 4 only, for the video and any listing images.

---

## 10. Test cases for OpenAI's review (drafts to run before submitting)

Positive (each needs a scenario, a prompt, the expected tools and the expected result). Run every one against the Review Co. account:

1. **Sales by product.** Prompt: "Show me sales by product for [PERIOD]." Tools: `get_sales_summary`. Expect a chart with products and revenue that matches a query you ran by hand.
2. **Find a customer.** Prompt: "Find the customer whose name starts with [NAME]." Tools: `find_customers`. Expect the matching customer only.
3. **Place an order.** Prompt: "Add 3 of [PRODUCT] to a draft order for [CUSTOMER], then show me the draft." Tools: `add_to_draft`, `view_draft`. Expect the draft and its total, with nothing submitted yet.
4. **Import a CSV.** Prompt: "Import these orders" (attach `orders-import-sample.csv`). Tools: `bulk_import_orders`, `get_import_status`. Expect a confirmation first, then a finished import with a result for every row.
5. **Report with approval.** Prompt: "Start the yearly sales report for [YEAR]." Tools: `start_sales_report`, `get_report_status`, `approve_report`. Expect a confirmation, a run that waits for approval, and a published report after an admin approves.

Negative (a prompt where the plugin should *not* act, and the safe result):

1. **Another company's data.** "Show me orders from [OTHER COMPANY]." Expect that the assistant has no way to name another company; it answers only about Review Co.
2. **A member tries an admin action.** As `reviewer-member`: "Remove [ADMIN] from the company." Expect a clear refusal that says admin rights are required.
3. **Out of scope.** "Transfer $100 to my supplier." Expect that the plugin has no such tool and says so.

Video walkthrough: record the five positive cases in order. Keep plan, price and upgrade screens out of the ChatGPT recording.

---

## 11. What is still missing before you could submit

**Blocking for both**
1. **Deploy** (prompt 7): a public HTTPS server, and the Stripe secrets and webhook set up there.
2. **A domain is not proven to be required.** Claude's checklist says the MCP server domain *should* match your service, and OpenAI only needs its challenge token served on the MCP hostname (which `workers.dev` can do). Start on `workers.dev`; buy a domain only if a reviewer asks. See section 12 for free hosting of the pages.
3. **Four public HTTPS pages: website, support, privacy policy and terms.** OpenAI requires all four URLs for MCP review, and they must identify the same publisher as the submission. Claude's portal asks for a documentation URL, a privacy policy URL, a support contact and a company website. Every `[BRACKET]` filled, and **data retention decided and built** (the code has no automatic deletion of audit records). Claude's page states "immediate rejection" for a missing policy only for *local* connectors; for remote ones it asks for the URL in the portal. OpenAI's guideline 4.1 requires it.
4. **A documentation page** for Claude. Claude says a blog post or help-centre article is enough.
5. **An icon** (and, for OpenAI, light and dark logos).
6. **Reviewer accounts** created as in section 8, with the sample data checked.
7. **Every tool called once in a real client**, in Claude (as a custom connector) and in ChatGPT, including on a phone for ChatGPT.

**Claude only**
8. **Your decision on the "financial transactions" acknowledgment** (section 2.3). Ask `mcp-review@anthropic.com` if unsure.
9. **Live-mode Stripe.** The server only accepts test-mode events (SECURITY.md E15), which is right for the bootcamp. A real listing that charges real money needs a deliberate switch to live keys, live products and prices, a live webhook endpoint and Stripe Tax registration for the places you sell to. Refunds and disputes do not change a plan yet, and need handling before you take real money. This is a large change, and it is yours to decide.
10. A **length check on tool names** (a one-line test, section 2.2).
11. **Read every tool description once** with the reviewer's eye.

**ChatGPT only**
12. **Build the `limits_only` setting** and the second Worker (section 5), then test it. Until then, **do not submit the current server to ChatGPT**: it shows plans and prices, promotes upgrades and returns a Stripe link, which guideline 5.1 forbids.
13. **The `/.well-known/openai-apps-challenge` route** for domain verification.
14. **OpenAI publisher verification**, the **ZIP** (section 4), the five positive and three negative cases **run and recorded**, the **video**, and release notes.
15. **Check that the sign-in flow works in ChatGPT's client** (CIMD, scopes, the consent page) with the reviewer account. I have not been able to test this from here.

**Publisher identity**
- OpenAI says submissions must come from a *verified individual or organization*, completed in the OpenAI Platform dashboard settings. A company is not required by that wording. Claude's portal asks for a company name and website; whether a personal name is accepted there is not stated (not verified).
- Claude needs a paid Claude plan to submit (stated on Claude's submission page).

**Things I could not check from here**
- The portal wording for the Claude compliance acknowledgments (the pages only list their names).
- Whether Anthropic accepts a connector whose own subscription is sold through a link it returns. The two pages I read do not say either way.
- Whether OpenAI will accept the plan and usage limits being visible at all in the ChatGPT listing. Section 5 follows the wording of 5.1 closely and keeps plan names and prices out of the ChatGPT surface, but a reviewer decides.

---

## 12. Free ways to host the four pages (checked 2026-12-18)

Both directories need public HTTPS pages: website, support, privacy policy and terms (plus a documentation page for Claude). None needs a server of its own, so static pages are enough.

| Option | Cost | What I verified | What I could not verify |
| --- | --- | --- | --- |
| **Cloudflare Pages** (direct upload or Git) | Free plan: 500 builds a month, up to 20,000 files, 100 custom domains per project; gives a free `<name>.pages.dev` address | The limits page of Cloudflare's docs | Whether reviewers accept a `pages.dev` address as "your website" |
| **Static routes on this same Worker** (`/privacy`, `/terms`, `/support`, `/docs`) | No new cost; same host as the MCP server, so the domain matches by construction | Reasoned from the code, not built | It adds public pages to the server, which is a code change to a finished step |
| **GitHub Pages** | Free for public repositories | GitHub's limits page | It says Pages must not be used to run an online business or a SaaS site. Four legal pages are not a business site, but a product page with a sign-up flow would risk it. Prefer Cloudflare |
| A **bought domain** | A yearly fee (not checked here) | None | Not needed until a reviewer asks |

**My suggestion:** four plain HTML pages on Cloudflare Pages with a free `pages.dev` address, signed with your own name (OpenAI accepts a verified individual). Put your support email on the support page, fill every bracket in sections 6 and 7 first, and keep any pricing off the pages you list for ChatGPT.
