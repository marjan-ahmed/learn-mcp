import type { Client } from "pg";
import { withClient } from "./client";
import { withSpan } from "../observability";

// The ONE way tools reach the business tables (book lessons 19.8 and 19.9).
//
// Row-level security (db/neon/0007) shows a query only the rows of the company
// named in the transaction setting app.tenant_id. forTenant sets it:
//
//   BEGIN
//   SELECT set_config('app.tenant_id', $1, true)   -- $1 = ctx.orgId, a parameter
//   ... fn(client): the tool's own queries ...
//   COMMIT                                          -- or ROLLBACK if anything threw
//
// Why each piece:
//   - ctx comes from getTenant(), i.e. the verified access token. No tool takes
//     a company as input, so no prompt or argument can point a query at another
//     company.
//   - The org id is a PARAMETER ($1), never pasted into SQL text.
//   - `true` makes the setting LOCAL to this transaction. Hyperdrive lends the
//     same Neon connection to other requests afterwards; a session-wide SET
//     would follow the connection to the next borrower. A local one is gone at
//     COMMIT or ROLLBACK.
//   - Everything runs in ONE transaction, so a tool's reads see one consistent
//     snapshot and a write tool's statements commit or roll back together.
//
// Queries inside fn still say `org_id = $1` (defence in depth): RLS is the
// second wall, not the only one. test/query-scope.test.ts checks the first.

// The company a piece of work runs for. Only the company is needed here: the
// tenant module's context (src/tenant/context.ts) has this shape, so a handler
// passes getTenant() straight in.
//
// databaseBinding is the OTHER half of step 7's router: which Hyperdrive
// binding the tenants table says reaches this company's database. It is
// optional because a company with no tenants row is shared tier, and because
// scripts and tests that only know a company should keep working on the shared
// database. An enterprise row always names one, so a tool never has to know
// whether it is on the shared or the dedicated database: it calls forTenant
// with the context it was given, and the router picks the database.
export type TenantScope = { orgId: string; databaseBinding?: string };

export async function forTenant<T>(ctx: TenantScope, fn: (client: Client) => Promise<T>): Promise<T> {
  // An empty company would make RLS show nothing, which looks like "no data"
  // rather than the bug it is. Fail loudly instead.
  if (typeof ctx.orgId !== "string" || ctx.orgId.trim() === "") {
    throw new Error("forTenant needs a company (orgId) from the verified token.");
  }

  // The router: one line, and the only place a tier becomes a database.
  // db/client.ts refuses a name that is not a Hyperdrive binding or is missing
  // from this Worker, so a bad tenants row stops here instead of falling back
  // to the shared database.
  // Step 17: one span per transaction, with the company and the database it
  // went to, so a slow or failing query shows up in the trace under its tool.
  return withSpan("db.transaction", { "db.system": "postgresql", "db.binding": ctx.databaseBinding ?? "HYPERDRIVE", "stockroom.org_id": ctx.orgId }, () =>
    withClient(async (client) => {
      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        // Undo everything, then let the caller decide what to tell the user. The
        // ROLLBACK can fail too (the connection may be gone); the first error is
        // the one that matters.
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    }, ctx.databaseBinding),
  );
}

// Step 20: the only two queries that run with NO company set. A Stripe webhook
// has no signed-in user, so the company has to be found first. Each calls one
// database function (db/neon/0021) that returns the company for one exact
// Stripe ID and nothing else. The caller then uses forTenant as usual.
export function companyForCheckoutSession(sessionId: string): Promise<string | null> {
  return lookUpCompany("SELECT company_for_checkout_session($1) AS org_id", sessionId);
}

export function companyForSubscription(subscriptionId: string): Promise<string | null> {
  return lookUpCompany("SELECT company_for_subscription($1) AS org_id", subscriptionId);
}

function lookUpCompany(sql: string, stripeId: string): Promise<string | null> {
  return withClient(async (client) => (await client.query<{ org_id: string | null }>(sql, [stripeId])).rows[0]?.org_id ?? null);
}
