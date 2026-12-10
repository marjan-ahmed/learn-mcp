// Moves a company to a tier: writes its row in the tenants registry
// (db/neon/0008), which the tenant router reads on every request.
//
//   npm run tenant:set-tier -- <orgId> enterprise HYPERDRIVE_ENTERPRISE
//   npm run tenant:set-tier -- <orgId> shared                 (deletes the row)
//
// Changing a tier is an operator's job, never a tool's (TENANCY.md, decision
// 4), so this runs as the OWNER from .env.migrations, which points at the dev
// branch. To change the deployed server's registry, run it with DATABASE_URL
// set to the owner's connection string for the production branch (step-08),
// on purpose:
//   DATABASE_URL=... npm run tenant:set-tier -- <orgId> enterprise HYPERDRIVE_ENTERPRISE
//
// <orgId> is the company's Better Auth organization id. It lives in D1:
//   npx wrangler d1 execute learn-mcp-step-08-auth --remote --command "SELECT id, name, slug FROM organization"
//
// Moving a company does not move its rows. A company that moves to its own
// database starts empty there unless its data is copied over first.
import pg from "pg";

const [orgId, tier, binding] = process.argv.slice(2);

// Better Auth ids are short strings of letters, digits, "_" and "-".
if (!orgId || !/^[A-Za-z0-9_-]{1,100}$/.test(orgId) || (tier !== "shared" && tier !== "enterprise")) {
  console.error("Usage: npm run tenant:set-tier -- <orgId> enterprise <HYPERDRIVE_BINDING>");
  console.error("       npm run tenant:set-tier -- <orgId> shared");
  process.exit(1);
}
// The same rule src/db/client.ts applies: a binding name, never a connection
// string, and one that starts with HYPERDRIVE.
if (tier === "enterprise" && (!binding || !/^HYPERDRIVE_[A-Z0-9_]{1,50}$/.test(binding))) {
  console.error("An enterprise company needs its Hyperdrive binding name, like HYPERDRIVE_ENTERPRISE (as named in wrangler.jsonc).");
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Put the owner's connection string for your dev branch in .env.migrations (see .env.example).");
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
client.on("error", (err) => console.error("connection error:", err.message));
await client.connect();

try {
  if (tier === "shared") {
    // Shared is the default: no row (TENANCY.md, decision 5).
    const result = await client.query("DELETE FROM tenants WHERE org_id = $1", [orgId]);
    console.log(result.rowCount ? `Company ${orgId} is back on the shared tier.` : `Company ${orgId} was already on the shared tier.`);
  } else {
    await client.query(
      `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', $2)
       ON CONFLICT (org_id) DO UPDATE
         SET tier = EXCLUDED.tier, database_binding = EXCLUDED.database_binding, updated_at = now()`,
      [orgId, binding],
    );
    console.log(`Company ${orgId} is now enterprise tier, on ${binding}. Its next request goes to that database.`);
  }
} finally {
  await client.end();
}
