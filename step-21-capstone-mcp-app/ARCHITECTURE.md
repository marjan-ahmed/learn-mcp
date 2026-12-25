# Architecture: the boundaries of this server

Coding agents write most of this code, and nobody reads every line. So we govern the shape of the server instead: a few boundaries, each written down here, and each one that a search can check is checked by `scripts/check-architecture.sh` (`npm run check:architecture`) on every change.

**Rules change on purpose, never by accident.** Never change a rule and the code it governs in the same change. First change the rule here and in the script, in its own commit, with the reason. Then change the code.

Each rule says what it protects, where the code is allowed, and whether the script checks it.

## R1. Only the tenant module opens a transaction and sets the company

Row-level security filters every business table on `app.tenant_id`. If any other code could open a transaction or set that value, one mistake could run a query as the wrong company, or with no company at all.

- **R1a.** Only `src/db/tenant.ts` (`forTenant`) may send `BEGIN`, `COMMIT` or `ROLLBACK`, or call `set_config`. *Checked.*
- **R1b.** Only `src/db/client.ts` may import the `pg` driver at run time. A type-only import (`import type { Client } from "pg"`) is allowed anywhere, because it adds no code. *Checked.*

## R2. Keys and names are built only by the tenant helpers

A KV key or Durable Object name without the company in it is shared by every company.

- **R2a.** Only `src/tenant/names.ts` may write an `org:` string. *Checked.*
- **R2b.** Every `getByName` or `idFromName` call takes its name straight from `tenantObjectName(...)` or `companyObjectName(...)`. `newUniqueId` is not used. *Checked.*
- **R2c.** The KV namespace (`env.SETTINGS`) is used only in `src/settings.ts`, and each KV `get`, `put`, `delete` or `list` call there takes `key` or `tenantKey(...)`. *Checked. The script can't follow a variable, so it trusts that `key` was built by `tenantKey`.*

## R3. Each secret is read in one file

A secret read in one place can be reviewed in one place.

| Secret | The only file that may read it |
| --- | --- |
| `BETTER_AUTH_SECRET` | `src/auth/index.ts` |
| `CONFIRM_STATE_KEY` | `src/confirm.ts` |
| `STRIPE_SECRET_KEY` | `src/billing/stripe.ts` |
| `STRIPE_WEBHOOK_SECRET` | `src/billing/stripe.ts` |

- **R3a.** Each secret in `.dev.vars.example` is read only in its file in the table. A name in `.dev.vars.example` that is not in the table fails the check, so a new secret can't slip in without an owner. *Checked.*
- **R3b.** Only `src/db/client.ts` may read `connectionString`, or look up an `env` value by a name held in a variable (`env[name]`). It refuses any name that is not a Hyperdrive binding. *Checked.*
- **R3c.** Only `src/billing/stripe.ts` imports the `stripe` package at run time (type-only imports are fine). One file builds the client and checks webhook signatures, so one file decides that only test-mode keys are accepted. *Checked.*

## R4. Which folders may import which

- **R4a.** Only `src/db/tenant.ts` imports `src/db/client.ts`. Everything else reaches the database through `forTenant`. *Checked.*
- **R4b.** `widgets/` is browser code, bundled into the page the client shows. It may import `react`, `react-dom/client`, `@modelcontextprotocol/ext-apps`, other `widgets/` files and the shared Zod schemas in `src/sales/*-schema.ts`, and nothing else. *Checked.*
- **R4c.** `src/auth/` imports only `src/auth/` (and packages). Sign-in stands alone. *Checked.*
- **R4d.** `src/tenant/` imports only `src/tenant/`, `src/auth/` (to verify the token) and `src/db/` (to recheck membership). *Checked.*
- **R4e.** Business logic never reaches up: `src/sales/`, `src/state/`, `src/reports/` and `src/imports/` never import `src/tools/`, `src/ui/` or `src/server.ts`, except the shared error helpers in `src/tools/errors.ts`. *Checked.* `src/tasks/` and `src/events/` are left out for now: they import `get-report-status` and `rate-limit` from `src/tools/`. Bring them in once those helpers move out of `src/tools/`.
- **R4f.** No company or user in tool input: no Zod schema in `src/tools/` or `src/sales/*-schema.ts` has an `orgId`, `userId`, `org_id`, `user_id` or `companyId` field. The company and user come only from the verified token. *Checked.*

## What the check cannot catch

A search reads text, not meaning. These still need review and tests:

- Code that does the same thing a different way: a transaction opened by a helper with another name, a query string built in pieces, an `org:` key put together from parts, or an import through a re-export or a dynamic `import()` with a computed path.
- Whether a variable passed as a key (`key` in R2c) really came from the tenant helpers.
- Whether a query is correct, or whether row-level security policies are right. The cross-tenant tests (`test/two-users.test.ts`) check that.
- Secrets logged or returned by mistake. The redaction tests check that.
- Anything outside `src/` and `widgets/`, such as scripts, tests and migrations.
