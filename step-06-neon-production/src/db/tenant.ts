import type { Client } from "pg";
import { withClient } from "./client";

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
//   - ctx comes from getCaller(), i.e. the verified access token. No tool takes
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

// The company a piece of work runs for. Caller (src/auth/caller.ts) has this
// shape, so a tool passes getCaller() straight in.
export type TenantContext = { orgId: string };

export async function forTenant<T>(ctx: TenantContext, fn: (client: Client) => Promise<T>): Promise<T> {
  // An empty company would make RLS show nothing, which looks like "no data"
  // rather than the bug it is. Fail loudly instead.
  if (typeof ctx.orgId !== "string" || ctx.orgId.trim() === "") {
    throw new Error("forTenant needs a company (orgId) from the verified token.");
  }

  return withClient(async (client) => {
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
  });
}
