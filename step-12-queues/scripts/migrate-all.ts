// Migrates EVERY tenant database in one command (step 7):
//
//   shared      the database in .env.migrations (DATABASE_URL), as the owner
//   enterprise  each owner URL in ENTERPRISE_DATABASE_URLS, comma-separated
//
//   npm run db:migrate:all
//
// Why this exists: the same numbered files in db/neon must reach the shared
// database and every dedicated one, or an enterprise company's schema drifts
// from everyone else's and its tools start failing in a way the shared tier
// never sees. Running one script over the list is how the step keeps them in
// step.
//
// The list is configuration, not data: a connection string is a credential, so
// it lives in the git-ignored .env.migrations, never in the tenants table. The
// tenants table holds the binding NAME (HYPERDRIVE_ENTERPRISE); the owner URL
// for that database is what you add here when you create it.
//
// The script also checks that the tenants table and this list agree: every
// enterprise binding in the table needs a URL here. A configured URL with no
// tenant yet is fine (prepare the database before selling the tier); a tenant
// with no URL is not, because its migrations would silently never run.
import pg from "pg";
// Node runs these scripts directly (type stripping), which needs the extension
// in a relative import. scripts/ is outside tsconfig's include, so tsc never
// sees this line.
import { runMigrations } from "./migrate.ts";

function enterpriseUrls(): string[] {
  const list = process.env.ENTERPRISE_DATABASE_URLS ?? process.env.ENTERPRISE_DATABASE_URL ?? "";
  return list
    .split(",")
    .map((url) => url.trim())
    .filter((url) => url !== "");
}

async function enterpriseBindings(sharedUrl: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: sharedUrl });
  client.on("error", (err) => console.error("connection error:", err.message));
  await client.connect();
  try {
    // The owner bypasses row-level security, so this sees every company's row,
    // not only one. Read only: this script never changes a tier.
    const { rows } = await client.query<{ database_binding: string }>(
      "SELECT DISTINCT database_binding FROM tenants WHERE tier = 'enterprise' ORDER BY database_binding",
    );
    return rows.map((r) => r.database_binding);
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const sharedUrl = process.env.DATABASE_URL;
  if (!sharedUrl) {
    console.error("DATABASE_URL is not set. Put the shared database's owner connection string in .env.migrations (see .env.example).");
    process.exit(1);
  }

  const urls = enterpriseUrls();

  // Shared first: it creates the tenants table the check below reads, and an
  // enterprise database is only meaningful once the shared registry exists.
  await runMigrations(sharedUrl, "shared");

  const sharedBindings = await enterpriseBindings(sharedUrl);
  if (urls.length < sharedBindings.length) {
    throw new Error(
      `The tenants table names ${sharedBindings.length} enterprise database(s) (${sharedBindings.join(", ")}), ` +
        `but ENTERPRISE_DATABASE_URLS lists ${urls.length}. Add the missing owner connection string(s) to .env.migrations ` +
        `so every tenant database gets the same migrations.`,
    );
  }

  for (const [index, url] of urls.entries()) {
    // The label counts; it never prints the URL, which holds a password.
    await runMigrations(url, `enterprise-${index + 1}`);
  }

  console.log(`Done: shared and ${urls.length} enterprise database(s).`);
}

await main();
