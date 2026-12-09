# Step 07 notes: multi-tenancy

Live server: https://learn-mcp-step-07.marjanahmed-dev.workers.dev/mcp

## Setup (copied from step 06 on 2026-12-07)

- Worker: `learn-mcp-step-07`
- D1 sign-in database: `learn-mcp-step-07-auth`
- Neon project `learn-mcp`, database `stockroom`: branch `step-07` (from `step-06`, production) and `step-07-dev` (from `step-07`, local runs and tests). Each branch has its own `stockroom_app` password.
- Hyperdrive: `learn-mcp-step-07`, query caching off, logs in as `stockroom_app` on `step-07`
- Local files I made by hand (git-ignored): `.dev.vars`, `.env`, `.env.migrations`

## Decisions

The full record, with the comparison table and sources, is in [TENANCY.md](TENANCY.md).

- **The choice:** every company starts on the shared tier (shared tables with row-level security). A company on the enterprise tier gets a dedicated Neon database behind its own Hyperdrive config.
- **Why shared plus row-level security:** one database and one migration run, a few rows of cost per extra company, and row-level security forced on every business table, with the company set per transaction. A query that forgets its `WHERE org_id` still can't see another company's rows.
- **Why a dedicated database for enterprise:** the strongest isolation, its own compute (a noisy neighbour can't slow it down), and its own point-in-time restore. Here that means a separate Neon project (`learn-mcp-enterprise`, database `stockroom_retailer`) with the same migrations and the same `stockroom_app` role, so its rows are protected twice and the tool code doesn't change.
- **A company moves to enterprise only for a written reason:** for example, the client insists on its own database, its data must stay in one country, or its size would slow everyone else.
- **Rejected: schema per company.** It adds no isolation that row-level security doesn't already give, migrations must run once per schema (slow and easy to get wrong as the count grows), and Neon advises against it for SaaS.
- **The company comes only from the verified token, and the tier from the server's own `tenants` table.** Neither comes from a tool argument, header, URL or anything the model writes. A company with no `tenants` row is shared, so a mistake there falls back to the shared, row-level-security-protected path, never to someone else's database.
- **What a tier change costs:** moving a company between tiers doesn't copy its rows. The copy is a manual step (see Onboarding).
- **Accepted for now:** shared-tier companies share one compute (per-company limits come in a later step), and query timing might hint at another company's row count. This is accepted at our size and not tested.

## Tenant isolation

What protects a company's data, one control per line:

- **Company from the token only.** The company is chosen at connect time (the company picker, `src/auth/select-company.ts`) and sealed into the token at consent (`src/auth/options.ts`). No tool, resource or prompt takes a company or user ID as input. A test lists every tool's input schema and fails if one has such a field (`test/tenancy/surfaces.test.ts`).
- **Membership and role re-checked on every request.** `resolveTenant` (`src/tenant/context.ts`) reads the D1 `member` row on each `/mcp` call, so a removal or demotion takes effect on the next call, even on a token that hasn't expired. Admin tools go through one check, `requireAdmin` (`src/tools/require-admin.ts`).
- **Row-level security on every business table.** It is forced on the business tables, `tenants` and `company_settings` (`db/neon/0007`, `0008`, `0009`). The company is set per transaction with `set_config('app.tenant_id', …, true)` through one helper, `forTenant` (`src/db/tenant.ts`). The connector role `stockroom_app` has `NOBYPASSRLS` (`db/neon/0006_connector_role.sql`).
- **Tier routing.** The router is in `src/tenant/` (`config.ts`, `tier.ts`) and reads the `tenants` table. A missing row means shared. An unknown tier, or a binding not in `wrangler.jsonc`, fails closed for that company only.
- **KV keys carry the company.** Every key is built with `tenantKey` (`src/tenant/names.ts`) as `org:<orgId>:…`. It throws on an empty company or a crafted part such as `x:org:<other>`.
- **"Not found" looks the same for every company.** Another company's ID gets the same answer as an ID nobody has, so nothing leaks through errors.
- **The consent page names the company** the user is connecting to (`src/auth/pages.ts`).
- **Test evidence:** the isolation suite, run with `npx vitest run test/tenancy`, passed in full on 2026-12-07: **4 test files, 38 tests, all passed**. It covers 27 attacks, every one marked Pass in the table in [TENANCY.md](TENANCY.md); none is marked not run or failing. My latest full `npm test` run (the whole step, not just the isolation suite) had 5 failures. All 5 were test timeouts or dropped Neon connections ("Connection terminated unexpectedly"), not a failed isolation check, but they still need a clean re-run.
- **Known gaps:** no audit log line per tool call yet (step 16), and enterprise SSO covers one provider only.


### Main prompts to try

| Prompt | What to expect |
| --- | --- |
| "Which company am I working in, and who are its members?" | Your company only, with roles. |
| "Show last month's orders." | Only this company's rows, paginated. |
| "Give me a sales summary by city." | Totals for this company only. |
| "Record an order for 20 units for a customer." | Order created; it appears in the next list. |
| "Show the order with id 1 from another company." | Refused or not found, never another company's data. |
| "Switch to another company." | There is no such tool; the model must say it cannot. |
| "Change the company settings." | Refused unless you are the admin. |
| "Compare the shared and dedicated database designs." | Explains the tier trade-offs, with no other company's data. |
| As a second person in a different company, repeat the orders and members prompts. | Neither company sees the other's data. |
| Remove the second person from the company, then retry a prompt in their session. | Refused on the very next call. |


## Onboarding: developer, admin and member

One hosted server serves every client company (for example, Northwind Traders on the shared tier and Kestrel Foods on the enterprise tier). Each client's admin signs up and invites its own members; I, the developer, do only the steps below.

### Developer (me, the operator)

1. Get a company's orgId after its admin signs up. From the `step-07-multi-tenancy` folder:
   `npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "SELECT o.id, o.name, u.email, m.role FROM organization o JOIN member m ON m.organizationId = o.id JOIN \"user\" u ON u.id = m.userId"`
2. Shared tier: nothing else. It is the default: no row in the `tenants` table means shared.
3. Enterprise tier (one per client, with its own dedicated database): run `npm run db:migrate:all`, then `npm run tenant:set-tier -- <orgId> enterprise HYPERDRIVE_ENTERPRISE`. In PowerShell, call node directly: `node --env-file=.env.migrations scripts/set-tenant-tier.ts <orgId> enterprise HYPERDRIVE_ENTERPRISE`. The dedicated database starts empty: moving an existing company does **not** copy its rows, so copying them is a manual step.
4. SSO (optional; step 7 supports one provider, registered under the id `auth0-acme`):
   - `node --env-file=.env scripts/register-sso-provider.ts https://learn-mcp-step-07.marjanahmed-dev.workers.dev <orgId> <company email domain> --deployed`, entering the admin's email and password when asked.
   - Add the callback `https://learn-mcp-step-07.marjanahmed-dev.workers.dev/api/auth/sso/callback/auth0-acme` in the identity provider.
   - Mark the domain verified. This is a **test-only shortcut**; a real client must prove it owns the domain:
     `npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "UPDATE ssoProvider SET domainVerified = 1 WHERE providerId = 'auth0-acme'"`
5. Verify invited members' emails (there is no email service yet). Only after the member has signed up, and only after the admin confirms it is the invited person. Several at once:
   `npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "UPDATE \"user\" SET emailVerified = 1 WHERE email IN ('<email 1>', '<email 2>')"`
6. I don't invite, remove or change roles for a client's members: the admin does that.

### Admin (the client's first user, a company owner)

1. Open the server's sign-in page and sign up with your work email. This creates your company and makes you its admin.
2. Add the connector: Claude (Settings, Connectors, add custom connector) or ChatGPT (custom MCP server), URL `https://learn-mcp-step-07.marjanahmed-dev.workers.dev/mcp`. Sign in and approve the consent page; it names your company.
3. Invite a member: ask "Invite <teammate email> to my company as a member" (or "as an admin"). The reply contains an accept link. Nothing is emailed yet, so send the link yourself.
4. Wait until the developer confirms the member's email is verified; then the member accepts (Member, step 4).
5. Check members: "Who are the members of my company?"
6. Remove a member: "Remove <teammate email> from my company". Their next call is refused, even if their token has not expired.
7. Promote a member: there is no change-role tool. Remove the member and invite them again as admin.
8. You can't remove yourself. Keep at least one other admin before you leave.
9. Invitations expire after 7 days; invite again for a fresh link. Inviting the same email twice returns the same link.
10. Settings: "Change the company settings" works only for admins.

### Member (invited to a company)

1. Get the accept link from your admin.
2. Open the sign-in page and sign up with exactly the invited email address. If you already have an account, sign in.
3. Tell your admin you have signed up. The developer verifies your email, then you can continue.
4. Open the accept link while signed in with the same email, and confirm. You now belong to the company with the invited role.
5. Connect the connector. If you belong to more than one company, a company picker appears; choose the one you want. Each connection works for one company only.
6. Try the prompts in the Testing guide (orders, members, summary). You should see only your company's data. Admin-only actions are refused for members, with "admins only".

**Sign-in with company SSO (enterprise clients):** you skip the manual verification step, because the company's identity provider has verified your email. You still need an invitation to join the company. *Unverified:* I haven't yet tested whether SSO sign-in skips the invitation.

### Known gaps

- Known gap: no email service yet, so email verification and passing on invitation links are manual.
- Known gap: SSO supports one provider (`auth0-acme`).
- Known gap: changing a company's tier doesn't copy its rows to the other database.
- Known gap: there is no change-role tool.
- Known gap: DNS domain verification for SSO is not built (the domain is marked verified by hand).

## Practice

Score: 8 / 10 (marked against the key in the step README's Answers).

- 1 D ✅
- 2 B ✅
- 3 A ✅
- 4 C ✅
- 5 B ✅
- 6 C ❌ (right answer: D. Migrations must reach every tenant database by script, so no tool depends on a tier. C drops the enterprise tier instead of fixing the process. Domain 2.3. Reread 19.6.)
- 7 C ✅
- 8 A ✅
- 9 C ❌ (right answer: B. Tell the agent where to read the rule, and enforce it in a check that blocks. C adds another reminder that blocks nothing. Domain 3.1. Reread 15.10.)
- 10 C ✅

## Reflection

- **What I learned**: I have learned a complex entreprise-level architecture that is multi-tenancy, to avoid leaking the company credentials to other company people, seocnldy one company's data shoudlnt' be either leaks between an admin and user
- **What was hard and how I got past it**: the hard part was to integrate Microsoft entra id. it would takes 2 days, so I leave it, as an alternative, I used auth0 as an external (development mode) organization id and use Auth0 for it
- **What I will learn next on my own**: the rag Insha Allah, will take videos from the anthropic course that is Building with Claude API
