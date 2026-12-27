# Architecture: the boundaries of this server

Coding agents write most of this code, and nobody reads every line. So we govern the shape of the server instead: a few boundaries, each written down here, and each one that a search can check is checked by `scripts/check-architecture.sh` (`npm run check:architecture`) on every change.

**Rules change on purpose, never by accident.** Never change a rule and the code it governs in the same change. First change the rule here and in the script, in its own commit, with the reason. Then change the code.

Each rule says what it protects, where the code is allowed, and whether the script checks it.

## R1. Only the tenant module opens a transaction and says who is asking

Row-level security filters every table on `app.tenant_id` (the person's own org) and `app.user_id` (the person). If any other code could set those, one mistake could show one student's work to another.

- **R1a.** Only `src/db/tenant.ts` (`forTenant`) may send `BEGIN`, `COMMIT` or `ROLLBACK`, or call `set_config`. *Checked.*
- **R1b.** Only `src/db/client.ts` may import the `pg` driver at run time. A type-only import (`import type { Client } from "pg"`) is allowed anywhere, because it adds no code. *Checked.*
- **R1c.** Only `src/billing/settle.ts` and the `redeem_seat` function may give or end a paid plan while the server runs. No tool can. *Checked: no other file in `src/` names `add_pass`, `add_seats` or `undo_payment`.*

## R2. Nothing is kept outside the databases

There is no KV, Durable Object, queue or Workflow in Slate yet, so no key or object name can be built without its org. Whoever adds one brings back a rule for its names. *Checked: none of those bindings may appear in `cloudflare.config.ts`.*

## R3. Each secret is read in one file

A secret read in one place can be reviewed in one place.

| Secret | The only file that may read it |
| --- | --- |
| `BETTER_AUTH_SECRET` | `src/auth/index.ts` |
| `GOOGLE_CLIENT_ID` | `src/auth/index.ts` |
| `GOOGLE_CLIENT_SECRET` | `src/auth/index.ts` |
| `CONFIRM_STATE_KEY` | `src/confirm.ts` |
| `SAFEPAY_API_KEY`, `SAFEPAY_SECRET_KEY`, `SAFEPAY_WEBHOOK_SECRET`, `SAFEPAY_TESTERS` | `src/billing/safepay.ts` |

- **R3a.** Each secret in `.dev.vars.example` is read only in its file in the table. A name that is not in the table fails the check, so a new secret can't slip in without an owner. *Checked.*
- **R3b.** Only `src/db/client.ts` may read `connectionString`, and nothing looks up an `env` value by a name held in a variable (`env[name]`). *Checked.*

## R4. Which folders may import which

- **R4a.** Only `src/db/tenant.ts` imports `src/db/client.ts`. Everything else reaches the database through `forTenant`. *Checked.*
- **R4b.** `widgets/` is browser code, bundled into the page the client shows. It may import `react`, `react-dom/client`, `@modelcontextprotocol/ext-apps` and other `widgets/` files, and nothing else. *Checked.*
- **R4c.** `src/auth/` imports only `src/auth/` (and packages). Sign-in stands alone. *Checked.*
- **R4d.** `src/tenant/` imports only `src/tenant/` and `src/auth/` (to read the membership). *Checked.*
- **R4e.** Business logic never reaches up: `src/progress.ts`, `src/db/`, `src/marking/` and `src/billing/` never import a tool, the UI or the server, except the shared error helpers in `src/tools/errors.ts`. *Checked.*
- **R4f.** No org or person in tool input: no Zod schema in `src/tools/` or `src/progress.ts` takes an org or user ID. They come only from the verified token. *Checked.*

## What the check cannot catch

A search reads text, not meaning. These still need review and tests:

- Code that does the same thing a different way: a transaction opened by a helper with another name, a query string built in pieces, or an import through a re-export or a dynamic `import()` with a computed path.
- Whether a query is correct, or whether row-level security policies are right. `test/isolation.test.ts` checks that.
- Secrets logged or returned by mistake. The redaction tests check that.
- Anything outside `src/` and `widgets/`, such as scripts, tests and migrations.
