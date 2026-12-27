import { env } from "cloudflare:workers";
import { Client } from "pg";
import { safeDbErrorFields } from "../tools/errors";

// The learning-records database (Neon Postgres). Sign-in stays in D1.
//
// One connection per call, opened and closed inside the same request: a Worker
// keeps nothing between requests (book lesson 17.4). Opening one is cheap,
// because Hyperdrive already holds warm connections to Neon and lends one for
// the length of a transaction. We log in as slate_app, never the owner.
//
// Tools never call this. They use forTenant or forClass (src/db/tenant.ts),
// which set the org and user that row-level security filters on.
export async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });

  // An "error" event with no listener would crash the request. The query that
  // was running still rejects, so the tool can answer with a clear error.
  // `closing`: the Workers runtime reports the close we asked for as an error a
  // moment after client.end(), which isn't worth a log line.
  let closing = false;
  client.on("error", (err) => {
    if (closing) return;
    // Never the connection string or row data: only the safe fields.
    console.error(JSON.stringify({ event: "pg_client_error", ...safeDbErrorFields(err) }));
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    closing = true;
    await client.end().catch(() => {});
  }
}
