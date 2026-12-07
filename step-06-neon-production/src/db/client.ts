import { env } from "cloudflare:workers";
import { Client } from "pg";
import { safeDbErrorFields } from "../tools/errors";

// The business database (Neon Postgres). Auth stays in D1; this is for sales data.
//
// One connection per call, opened and closed inside the same request: a Worker
// keeps nothing between requests (book lesson 17.4), and a socket opened in one
// request can't be used by the next. Since step 6 the address is Hyperdrive's
// (env.HYPERDRIVE.connectionString): opening a client here is cheap, because
// Hyperdrive already holds warm connections to Neon and lends one for the
// length of a transaction. We log in as stockroom_app, never the owner.
//
// Since prompt 6 tools never call this directly: they use forTenant
// (src/db/tenant.ts), which opens the transaction and sets the company that
// row-level security filters on. Without it a query sees no business rows.
export async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });

  // pg's Client is an EventEmitter. When Neon closes the connection (the compute
  // scales to zero, the network drops), it emits "error". An "error" event with
  // no listener is thrown, so the whole request would crash as an unhandled
  // error. With a listener we log it; the query that was running still rejects,
  // so the tool can return a clear, recoverable error instead.
  //
  // `closing`: in the Workers runtime the socket reports "This socket has been
  // closed." as an error a moment AFTER client.end() has finished. That is
  // the close we asked for, not a failure, so it isn't logged (it used to show
  // up as noise on stderr after every call).
  let closing = false;
  client.on("error", (err) => {
    if (closing) return;
    // Never log the connection string (it holds the database password) or row
    // data: only the safe fields (src/tools/errors.ts).
    console.error(JSON.stringify({ event: "pg_client_error", ...safeDbErrorFields(err) }));
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    // Already closed by an error is fine; there is nothing left to clean up.
    closing = true;
    await client.end().catch(() => {});
  }
}
