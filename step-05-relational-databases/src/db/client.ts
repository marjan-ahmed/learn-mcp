import { env } from "cloudflare:workers";
import { Client } from "pg";

// The business database (Neon Postgres). Auth stays in D1; this is for sales data.
//
// One connection per call, opened and closed inside the same request: a Worker
// keeps nothing between requests (book lesson 17.4), and a socket opened in one
// request can't be used by the next. In step 6 only the address changes
// (env.HYPERDRIVE.connectionString instead of env.DATABASE_URL), not this shape.
export async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.DATABASE_URL });

  // pg's Client is an EventEmitter. When Neon closes the connection (the compute
  // scales to zero, the network drops), it emits "error". An "error" event with
  // no listener is thrown, so the whole request would crash as an unhandled
  // error. With a listener we log it; the query that was running still rejects,
  // so the tool can return a clear, recoverable error instead.
  client.on("error", (err) => {
    // Never log the connection string: it holds the database password.
    console.error(JSON.stringify({ event: "pg_client_error", message: err.message }));
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    // Already closed by an error is fine; there is nothing left to clean up.
    await client.end().catch(() => {});
  }
}
