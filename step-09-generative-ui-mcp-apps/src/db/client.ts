import { env } from "cloudflare:workers";
import { Client } from "pg";
import { safeDbErrorFields } from "../tools/errors";

// The business database (Neon Postgres). Auth stays in D1; this is for sales data.
//
// One connection per call, opened and closed inside the same request: a Worker
// keeps nothing between requests (book lesson 17.4), and a socket opened in one
// request can't be used by the next. Since step 6 the address is Hyperdrive's
// (env.HYPERDRIVE.connectionString, or an enterprise company's own binding):
// opening a client here is cheap, because
// Hyperdrive already holds warm connections to Neon and lends one for the
// length of a transaction. We log in as stockroom_app, never the owner.
//
// Since prompt 6 tools never call this directly: they use forTenant
// (src/db/tenant.ts), which opens the transaction and sets the company that
// row-level security filters on. Without it a query sees no business rows.
//
// Step 7 adds a second binding for enterprise companies (their own Neon
// database). The binding name travels as an argument because it comes from the
// tenants table; it is still code that chooses WHAT is allowed to be looked up:
// only a Hyperdrive binding may be named, so a corrupted tenants row can never
// turn into a read of BETTER_AUTH_SECRET or another env value. The default is
// the shared binding, which keeps scripts and tests that only carry a company
// on the shared path.
const BINDING_NAME = /^HYPERDRIVE(?:_[A-Z0-9_]+)?$/;

function hyperdriveFor(bindingName: string): Hyperdrive {
  if (!BINDING_NAME.test(bindingName)) {
    throw new Error(`"${bindingName}" is not a Hyperdrive binding name. Refusing to read another env value as a database.`);
  }
  const binding = (env as unknown as Record<string, unknown>)[bindingName];
  if (
    typeof binding !== "object" ||
    binding === null ||
    typeof (binding as Hyperdrive).connectionString !== "string" ||
    (binding as Hyperdrive).connectionString === ""
  ) {
    // Fail closed: an enterprise company whose binding is missing must not
    // quietly run on the shared database, where its data is not.
    throw new Error(`No Hyperdrive binding named ${bindingName} on this Worker. Refusing to fall back to another database.`);
  }
  return binding as Hyperdrive;
}

export async function withClient<T>(fn: (client: Client) => Promise<T>, bindingName = "HYPERDRIVE"): Promise<T> {
  const client = new Client({ connectionString: hyperdriveFor(bindingName).connectionString });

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
