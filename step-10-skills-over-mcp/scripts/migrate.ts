// Two migration folders, never mixed up:
//   db/d1-auth = sign-in tables (SQLite on D1), applied by `wrangler d1 migrations apply`;
//   db/neon    = business tables (Postgres on Neon), applied by this script.
//
// Applies the numbered SQL files in db/neon/ in name order, once each,
// and records every file it ran in schema_migrations (book lesson 19.6).
//
//   npm run db:migrate            -> the database in .env.migrations (your dev branch, as the owner)
//   DATABASE_URL=... npm run db:migrate  -> another branch (a variable already
//                                    set wins over .env.migrations)
//   npm run db:migrate:all        -> EVERY tenant database: the shared one plus
//                                    each owner URL in ENTERPRISE_DATABASE_URLS
//                                    (step 7; see scripts/migrate-all.ts)
//
// Step 7 gives an enterprise company its own Neon database. The files in
// db/neon are the same for every database, so the schema can never drift
// between the shared tier and a dedicated one: run this script against each
// one, and the runner's schema_migrations table in each database records what
// it got.
//
// Rules: name files 0001_what.sql, 0002_next.sql, ...; never edit a file after it
// ran (add a new one instead); don't put BEGIN/COMMIT in a file, because the
// runner already wraps each file in its own transaction.
//
// Row-level security (since 0007): the business tables show and accept only
// the rows of the company in app.tenant_id. A migration that reads or writes
// ROWS of a business table (a backfill, a data fix) must set the company
// itself, once per company, inside the file:
//   SELECT set_config('app.tenant_id', 'org_...', true);
// The `true` scopes it to the migration's own transaction (the runner wraps
// each file in one), so it can't leak into the next file. Schema changes
// (ALTER TABLE, CREATE INDEX) don't need it. The owner running this has
// BYPASSRLS today, so a migration that forgot would still work here, and then
// fail silently (touching no rows) the day the owner loses it: set it anyway.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";

const dir = join(import.meta.dirname, "..", "db", "neon");

export type MigrationResult = { applied: number };

// Runs every pending file against one database. Exported so scripts/migrate-all.ts
// can use exactly the same rules for the shared and the dedicated databases.
export async function runMigrations(url: string, label = ""): Promise<MigrationResult> {
  const prefix = label === "" ? "" : `[${label}] `;
  const client = new pg.Client({ connectionString: url });
  client.on("error", (err) => console.error(`${prefix}connection error:`, err.message));
  await client.connect();

  try {
    // The runner's own record: one row per file that ran. filename is the primary
    // key, so the same file can never be recorded twice.
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   text        PRIMARY KEY,
        sha256     text        NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await client.query<{ filename: string; sha256: string }>(
      "SELECT filename, sha256 FROM schema_migrations",
    );
    const done = new Map(rows.map((r) => [r.filename, r.sha256]));

    const files = (await readdir(dir)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
    let applied = 0;
    for (const file of files) {
      const sql = await readFile(join(dir, file), "utf8");
      const hash = createHash("sha256").update(sql).digest("hex");
      const previous = done.get(file);
      if (previous !== undefined) {
        // Ran before. A different fingerprint means someone edited it afterwards,
        // and other databases would never get that edit, so refuse.
        if (previous !== hash) {
          throw new Error(`${file} changed after it ran. Never edit an applied migration: add a new numbered file instead.`);
        }
        continue;
      }
      // Each file in its own transaction: if any statement fails, nothing from
      // this file is applied and it is not recorded.
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename, sha256) VALUES ($1, $2)", [file, hash]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`${file} failed, so nothing from it was applied: ${(err as Error).message}`);
      }
      console.log(`${prefix}applied ${file}`);
      applied++;
    }
    console.log(
      applied > 0
        ? `${prefix}${applied} migration(s) applied.`
        : `${prefix}Nothing to apply: the database is up to date.`,
    );
    return { applied };
  } finally {
    await client.end();
  }
}

// `npm run db:migrate` (one database, the default). Importing this file for
// runMigrations does not run anything: the guard below is false then.
async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set. Put the owner's connection string for your dev branch in .env.migrations (see .env.example).");
    process.exit(1);
  }
  await runMigrations(url);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
