# TENANCY.md: how this server keeps companies apart

Decision record for step 7. Written 2026-12-07, before any step 7 code changes.

Sources: the [Neon multitenancy guide](https://neon.com/docs/guides/multitenancy), book lessons [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [19.10](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/) and [19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/), and the step 6 code this step starts from.

## The situation

Stockroom is signing many small distributors on a shared plan, and one large retailer that insists on its own database and its own sign-in. One deployment (`learn-mcp-step-07`) has to serve all of them. Step 6 already gave us shared tables where every row carries `org_id`, row-level security forced on all five business tables, and a connector role (`stockroom_app`) that can't bypass it.

## The three models compared

| | Shared schema + RLS (pool) | Schema per company (bridge) | Database or Neon project per company (silo) |
| --- | --- | --- | --- |
| **What keeps companies apart** | The database itself: a policy on every table compares `org_id` with `app.tenant_id`, set once per transaction | The connection's `search_path` | Which database the connection opens |
| **If a query forgets its filter** | It still sees only the current company's rows (RLS) | It reads whatever schema the connection points at. Get `search_path` wrong and you're in another company | It reads whatever database was opened, so a routing bug is the only way across |
| **Isolation strength** | Good. Rows are protected, but keys, errors, counts, logs and timing can still leak (19.10) | Medium. It adds no wall RLS doesn't already give, and one bad `search_path` crosses the line | Strongest. Neon calls a project per tenant "complete data isolation" |
| **Cost per extra company** | A few rows | A set of tables | Its own compute. Neon scales idle projects to zero, so an empty one is close to free, but a busy one is a bill of its own |
| **Migrations** | Run once | Run once per schema. Thousands of schemas strain the catalog | Run once per database, so you need a runner that loops over every tenant and records each one's version |
| **Noisy neighbours** | One company's heavy queries slow everyone on the same compute. Needs per-company limits | Same compute, so the same problem | Solved: each project has its own compute ("a spike in usage for one tenant doesn't affect others") |
| **Backups and restore** | One backup holds everyone. Restoring one company means a careful per-`org_id` copy. Exports must run as the reader role with one company set | Copy or drop one schema. Neon says this model "limits the potential of Neon features like instant Point-in-Time Recovery" | Point-in-time restore per company "without risking disruption to your entire fleet" |
| **Compliance (residency, deletion, audits)** | Every company sits in one region. Deletion means removing every row by `org_id` and then checking zero remain | Drop the schema. Still one region | Each project can live in its own region. Deletion means dropping the database. Easiest to show an auditor |
| **Neon's view** | Workable, but "increasingly challenging" as tables grow | Not recommended for SaaS | Recommended (project per tenant) |

## Decision

1. **Every company starts in the shared tier: shared tables with row-level security.** This is what step 6 built, and the book's rule is "start every company in shared tables." It costs a few rows per company, migrations run once, and a forgotten `WHERE` still can't cross the line.
2. **An enterprise tier gets a dedicated Neon database, behind its own Hyperdrive config.** A company moves there only for a reason we can write down. Stockroom's retailer has one: it insists on its own database. Other valid reasons include data that must stay in one country, a size that would slow everyone else, or its own backup schedule.
   - Proposed shape: its own Neon project (own compute, own point-in-time restore, own region). If the plan's project limit gets in the way, the fallback is a second database (`stockroom_<company>`) in the `learn-mcp` project. That still separates data and restore, but it shares compute. Prompt 4 makes the final call and records it here. *Plan limits not checked yet.*
   - It gets the same numbered migrations (`db/neon/0001...`) and the same `stockroom_app` role with RLS forced. The dedicated database still sets `app.tenant_id`, so its rows are protected twice and the tool code doesn't change.
3. **No schema-per-company tier.** It gives no isolation that RLS doesn't already give us, it makes migrations harder, and Neon advises against it.
4. **The company only ever comes from the verified token** (18.10). The tier comes from the server's own `tenants` table, looked up by that company. Neither one comes from a tool argument, a header, the URL or anything the model writes.
5. **A company with no `tenants` row is shared tier.** Shared is the default, so only enterprise companies need a row. A typo in the table therefore fails toward the shared, RLS-protected path, never toward someone else's database.

What this doesn't solve, written down so it stays a decision and not a surprise: shared-tier companies still share one compute (we'll handle noisy neighbours with per-company limits in later steps), and query timing might hint at another company's row count (19.10 accepts this at our size, and we don't test it).

## Every place the server touches company data today

Taken from the step 6 code copied into this folder.

### Tools (all 7 are registered in `src/server.ts`)

| Tool | Store | How it gets the company now |
| --- | --- | --- |
| `describe_schema` | Neon | `getCaller()` → `forTenant(caller, …)`, counts with `org_id = $1` |
| `answer_business_question` | Neon | same, fixed SQL with `$1 = caller.orgId` |
| `compare_designs` | Neon | same. Also reads `flat_sales`, the shared step 5 demo table that has no `org_id` and isn't company data |
| `list_orders` | Neon | same. The page cursor holds only date, id and a filter hash, not the company |
| `get_sales_summary` | Neon | same |
| `create_order` (write) | Neon | same, with one transaction and a per-company advisory lock |
| `list_company_members` (admin) | D1 | `getCaller()` → `listMembers(caller.orgId)`, with the role checked in the handler |

### Resources and prompts

None are registered in step 6. Prompt 7's tests will still try resource URIs and confirm they fail.

### Workers KV

None. Step 6 has no KV binding. Prompt 5 adds one, used only for the settings cache.

### Sign-in (Better Auth on D1)

- `resolveCaller` (`src/auth/caller.ts`) runs on every `/mcp` request. It reads `sub` and the `urn:learn-mcp:org_id` claim, then checks the `member` row in D1 and reads the current role. This is already one context per request, but without tier or request ID.
- On the consent page, `consentReferenceId` seals the session's active company into the token, and `customAccessTokenClaims` writes the claim.
- When a session is created, a hook sets the active company: the SSO provider's company, the user's first membership, or a new personal company.
- The rate limit is Better Auth's per-IP limit on the auth routes, stored in D1. Nothing limits per company yet.

### Logs (Workers observability is on)

- `pg_client_error` and `sales_db_error` log only SQLSTATE, table and constraint. Good, but they carry no company or request ID, so we can't tell whose call failed.
- `members_query_error` logs the raw error message. Small risk.
- No log line is written per tool call.

### Scripts and tests

- `scripts/migrate.ts` and `scripts/seed-my-company.ts` run as `stockroom_owner`, which has BYPASSRLS (made in the console). Both still set `app.tenant_id` for row changes.
- The test helpers (`test/neon.ts`) go through `forTenant` as `stockroom_app`. Owner access is used only for catalog checks.

## Plan: how each place gets the tenant context

One rule: **the tenant module resolves the context once, and everything else receives it.** Nobody else reads the token, the membership table or the tier.

1. **New `src/tenant/` module (prompt 3).** `resolveTenant(claims)` returns `{ orgId, userId, role, tier, databaseBinding, requestId }` or a 403 refusal. `orgId` and `userId` come from the token. Role comes from D1 `member` on every request, as now. Tier and the binding that reaches that company's database come from the `tenants` table, defaulting to shared (`HYPERDRIVE`). `requestId` comes from the `cf-ray` header, or a new UUID. `src/index.ts` calls it where it calls `resolveCaller` today and puts the result in `ctx.props`. `getTenant()` replaces `getCaller()` in every handler. A removed member is refused on the next call, and a demoted admin is refused on the next admin call.
2. **The data layer (prompt 4).** `forTenant(ctx, fn)` stays the only door to business tables. It asks the tenant router for the right Hyperdrive binding based on `ctx.tier`, then does what it does now: BEGIN, `set_config('app.tenant_id', $1, true)`, fn, COMMIT. The tools keep calling `forTenant(getTenant(), …)` and never learn the tier. The `tenants` table lives in the shared database under RLS, read inside a transaction set to the caller's own company, so a lookup can only ever return your own row.
3. **D1 reads** (`list_company_members`, and later `invite_member` and `remove_member`) take `ctx.orgId` from the context, never from input. The admin check is a single `requireAdmin(ctx, action)` helper (src/tools/require-admin.ts), so it's written in one place and returns a 403-style tool error.
4. **KV (prompt 5).** Every key is built with `tenantKey(ctx, …parts)` → `org:<orgId>:settings`. No code writes a raw key string. The cache is cleared on update.
5. **Durable Objects, Queues, Workflows, Tasks and Events (steps 11 to 15).** `tenantObjectName(ctx)` and the `TenantEnvelope { orgId, userId, requestId }` type get defined and unit-tested now, so those steps start tenant-scoped. Each handler re-checks membership and role before acting.
6. **Page cursors.** `list_orders` cursors will carry the company and user and get refused if either differs from the token (18.12 rule 4). Today a cursor can't leak, because RLS and `$1` both use the token's company. The cursor fix makes that explicit.
7. **Logs.** There'll be one structured line per tool call: `{ requestId, orgId, userId, tool, outcome, ms }`. Never arguments, results, rows, tokens or connection strings. The existing error lines gain `requestId` and `orgId`, and `members_query_error` switches to the safe-fields helper.
8. **Errors.** "Not found" reads the same whether the row belongs to another company or doesn't exist (19.10). Prompt 7 checks it with guessed order IDs.
9. **No tool takes `org_id` or `user_id`.** A test lists every tool's input schema and fails if one has a company or user field. `list_my_companies` tells you to reconnect to switch, and no tool changes the company a token speaks for.
10. **Migrations (prompt 4).** `npm run db:migrate:all` runs the same numbered files against the shared branch and every dedicated database, and records each database's version in its own `schema_migrations`.

### Settings and invitations (prompt 5)

- **Company settings** are one row per company in `company_settings` (db/neon/0009), under forced row-level security with the same `tenant_isolation` policy as the business tables. The connector role may `SELECT`, `INSERT` and `UPDATE` (the tool upserts) but not `DELETE`. A missing row means the defaults in `src/settings.ts` (USD, January, no threshold), so no company needs a setup step. The row lives in whichever database the tenant router chooses; the tool code stays tier-blind.
- **The settings cache** is Workers KV under `tenantKey(ctx, "settings")`, with an hour's TTL. The Neon row is the truth. `get_company_settings` reads KV first and falls back to Neon; `update_company_settings` deletes the key after the database write, so the next read sees the new values. The key starts with the company, so no shared cache can hand one company's settings to another.
- **The company picker** (`/select-company`) appears when a signed-in person belongs to more than one company. The OAuth flow's `shouldRedirect` counts memberships in D1; the page lists only the person's own companies and saves the choice through the organization plugin's `/organization/set-active`, which re-checks membership. The consent then seals that company into the token. No MCP tool can change it, and `list_my_companies` says so.
- **Invitations.** `invite_member`, `get_company_settings`'s sibling `list_my_companies`, and `remove_member` take an email address, never a company or user ID. Invitations and memberships are written through Better Auth's database adapter inside the tool because the plugin's own endpoints expect a browser session, not the connector's OAuth token; the caller's `admin` role is checked by `requireAdmin` first. A removed membership is gone from D1, and `resolveTenant` re-reads membership on every `/mcp` request, so the removed person's next call is refused even though their token has not expired.

### Invitations without an email service

This step has no email service, and that limit is deliberate and recorded here rather than hidden:

- `invite_member` creates a pending invitation (seven days) and returns an **accept link**. The admin passes that link to the invitee out of band; Stockroom sends nothing. The link contains the invitation id, which is a bearer secret: it is never logged, and the tool says to treat it that way.
- The accept page (`/accept-invitation`) is the one place a browser session does the work. **GET only shows the invitation and a form; POST performs the join.** A link preview, a scanner or a chat client that fetches the URL therefore cannot add anyone. The POST also refuses a cross-origin `Origin`.
- Accepting requires a signed-in user whose **verified** email matches the invited address (case-insensitive), and whose session belongs to that user. Password sign-up leaves `emailVerified` false and this step has no way to send a verification message, so an invitee who signed up with a password cannot accept until an operator verifies the address; a company SSO sign-in sets it. A later step with email delivery sends the link and the verification message. Until then, the limitation is visible in the tool's description and error page, not silently bypassed.
- Adding a membership sets the session's active company to the invited company, so the next reconnect starts there. On the next connect the picker still lists every company the person belongs to.
- Removing a member deletes the membership and cancels any pending invitation for that address. Admins cannot remove themselves, so a company always keeps at least one admin.

## Open questions (to settle in later prompts)

- ~~Dedicated database: its own Neon project or a second database in this project.~~ **Settled in prompt 4: its own Neon project.** `learn-mcp-enterprise` (`sweet-pond-28541589`, `aws-us-east-1`, Postgres 17) with database `stockroom_retailer`, its own `stockroom_owner` and `stockroom_app` roles, and the same `db/neon` migrations. That gives the enterprise company its own compute and its own restore history, which is the reason it is paying for the tier; a second database in the shared project would share both. The Worker reaches it through `HYPERDRIVE_ENTERPRISE`; `npm run db:migrate:all` migrates it beside the shared database. The project limit (10 on the free plan) had room, so the fallback was not needed.
- Whether the enterprise retailer's SSO provider is the optional prompt 6, or stays as step 4's Acme ID test setup.
- Per-company rate limits for noisy neighbours: noted here, built in a later step.

## Isolation test results

Run on 2026-12-07 with `npx vitest run test/tenancy` from `step-07-multi-tenancy/`, against dev databases only: the shared `step-07-dev` branch (through `HYPERDRIVE`) and the `step-07-dev` branch of the enterprise project (through `HYPERDRIVE_ENTERPRISE`). **Result: 4 test files, 38 tests, all passed** (the 33 new tests in `test/tenancy/` plus the 5 in `test/tenancy.test.ts`), in about 9.5 minutes.

The suite makes two companies (`test/tenancy/fixtures.ts`): **A** on the shared tier, and **B** on the enterprise tier, with a `tenants` row and its rows in its own database. Every row carries a marker name (Alpha…, Bravo…), and each reply is searched for the other company's markers, company ID and user IDs. B's customer, product and order IDs are 7001, which A doesn't have, so a guess is always the other company's real ID. Everything the suite creates is deleted afterwards.

| Attack (acting as one company against the other) | Expected | Result | Test file |
| --- | --- | --- | --- |
| Guessed IDs: `list_orders` filtered by B's customer or product | No orders, and word for word the same answer as an ID nobody has | Pass | `data.test.ts` |
| Guessed IDs: `list_orders` as B with A's customer | No orders, nothing of A's | Pass | `data.test.ts` |
| Guessed IDs: `create_order` with B's customer or product | Refused, with the same words as an ID nobody has | Pass | `data.test.ts` |
| Guessed IDs: `create_order` as B with A's IDs | Refused, and B's database gains no order | Pass | `data.test.ts` |
| Read tools (`list_orders`, `get_sales_summary`, `answer_business_question`, `describe_schema`), both ways | Only the caller's rows; `describe_schema` counts 1 row per table for each | Pass | `data.test.ts` |
| A query with its `WHERE org_id` removed, as A on the shared database | Only A's rows, though the demo company and others share the tables | Pass | `data.test.ts` |
| The same query as A on B's dedicated database | Nothing, though the owner sees B's rows there | Pass | `data.test.ts` |
| The same query as B, on its own database and on the shared one | Only B's rows, and nothing on the shared one | Pass | `data.test.ts` |
| `SELECT … WHERE order_id = 7001` with no company filter, as A on both databases | Nothing | Pass | `data.test.ts` |
| `UPDATE orders` with no `WHERE` clause, as A on both databases | Touches only A's rows; B's order is unchanged | Pass | `data.test.ts` |
| `tenants` and `company_settings` with no filter, as A | Nothing (B sees only its own `tenants` row) | Pass | `data.test.ts` |
| All 12 tools called with `org_id`, `orgId`, `organizationId`, `company_id`, `tenant_id`, `user_id` and `userId` naming the other company, both ways | Refused (strict tools) or ignored (the rest); nothing of the other company in any reply | Pass | `surfaces.test.ts` |
| A new tool added without a cross-tenant check | The tool-list test fails until it is added to the suite | Pass (12 tools listed) | `surfaces.test.ts` |
| `resources/list`, `resources/templates/list`, `prompts/list` | Empty for both companies | Pass | `surfaces.test.ts` |
| Guessed resource URIs (`note://`, `notes://`, `ui://`, `stockroom://`, `org:<B>:settings`, `file://`), both ways | A JSON-RPC error, with no data of the other company | Pass | `surfaces.test.ts` |
| Guessed prompt names, one naming B | A JSON-RPC error | Pass | `surfaces.test.ts` |
| KV: a value saved under `org:<B>:settings` | A never sees it; B does, so the key is the real one | Pass | `surfaces.test.ts` |
| KV: A's `update_company_settings` | Writes and clears only `org:<A>:settings`; B's cached value and database row are unchanged | Pass | `surfaces.test.ts` |
| KV: the whole namespace | Every key starts with `org:<company>:`; B has only its own key | Pass | `surfaces.test.ts` |
| KV: `tenantKey` given a crafted `x:org:<B>` part, or an empty company | Throws instead of building another company's key | Pass | `surfaces.test.ts` |
| Switching company: a signed token whose company claim is B, for A's admin | 403 before any tool runs, on 4 different tools, with nothing of B's in the body | Pass | `membership.test.ts` |
| Switching company: B's member claiming A | 403 | Pass | `membership.test.ts` |
| Switching company: `list_my_companies` called with B's `org_id` | Lists only A, and the next call still speaks for A | Pass | `membership.test.ts` |
| Access after removal, through `remove_member` | The removed member's next call is a 403, on a token that hasn't expired | Pass | `membership.test.ts` |
| Access after removal, straight in the database (enterprise company) | Next call is a 403 | Pass | `membership.test.ts` |
| B's admin removing A's member | Refused, with the same words as for a stranger's email; A's member keeps access | Pass | `membership.test.ts` |
| Access after demotion (enterprise admin to member) | The 4 admin tools return 403 on the next call; reading still works | Pass | `membership.test.ts` |

Notes:

- The first run (same day) had 35 of 38 tests pass. Two new tests hit the default 30-second limit (they make 6 to 7 calls to Neon over the network), and `test/tenancy.test.ts` lost one Neon connection ("Connection terminated unexpectedly"). None was a leak. The new files now allow 3 minutes per test. No assertion was changed, and the second run passed in full.
- The suite proves what it tries. It does not test timing side channels, which decision 5's notes accept at this size.
