import type { Client } from "pg";
import { withSpan } from "../observability";
import { withClient } from "./client";

// The ONLY way to reach a person's rows (book lessons 19.8 and 19.9).
//
// forTenant opens one transaction and tells Postgres who is asking, with values
// from the verified token. The policies in db/neon/0002_tenant_tables.sql then
// hide every other row, even from a query that forgot its WHERE.
//
// `set_config(..., true)` makes a setting local to this transaction. Hyperdrive
// lends the same connection to other requests afterwards, and a session-wide
// setting would follow it to the next person.

export type Self = { orgId: string; userId: string };

export async function forTenant<T>(who: Self, fn: (client: Client) => Promise<T>): Promise<T> {
  // An empty org or user would make every query return nothing, which looks
  // like "no data" instead of the bug it is.
  if (!who.orgId?.trim() || !who.userId?.trim()) throw new Error("A query needs the org and user from the verified token.");

  return withSpan("db.transaction", { "db.system": "postgresql", "slate.org_id": who.orgId }, () =>
    withClient(async (client) => {
      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [who.orgId, who.userId]);
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        // The connection may be gone too; the first error is the one that matters.
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    }),
  );
}

// Whose checkout or payment this is, for the two requests that carry no
// signed-in person: a payment link and Safepay's webhook. Both look it up in our
// own records by an ID nobody can guess, and then use forTenant as usual.
export async function ownerOf(kind: "checkout" | "payment", id: string): Promise<Self | null> {
  const sql = kind === "checkout" ? "SELECT org_id, user_id FROM checkout_owner($1)" : "SELECT org_id, user_id FROM payment_owner($1)";
  return withClient(async (client) => {
    const row = (await client.query<{ org_id: string; user_id: string }>(sql, [id])).rows[0];
    return row ? { orgId: row.org_id, userId: row.user_id } : null;
  });
}

// One more view of the plans on the website. It is about nobody, so it needs no
// person: the function adds 1 to today's number and can do nothing else.
export async function countPlansView(): Promise<void> {
  await withClient((client) => client.query("SELECT count_plans_view()"));
}
