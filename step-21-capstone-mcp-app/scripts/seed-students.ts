// Puts the three made-up students (db/seed/d1-students.sql) into the LOCAL
// sign-in database. It never touches the deployed one. With DATABASE_URL set (the
// development branch in .env.migrations) two of them also get practice marks.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const root = join(import.meta.dirname, "..");
const cf = (...args: string[]) => execFileSync(process.execPath, [join(root, "node_modules", "cf", "bin", "cf"), ...args], { cwd: root, stdio: "inherit" });
const id = /const D1_ID = "([^"]+)"/.exec(readFileSync(join(root, "cloudflare.config.ts"), "utf8"));
const database = id![1]!;
// Comment lines go: the query is passed on the command line.
const sql = readFileSync(join(root, "db", "seed", "d1-students.sql"), "utf8").replace(/^--.*$/gm, "").replace(/\s*\n\s*/g, " ").trim();
cf("d1", "migrations", "apply", database, "--local", "--dir", "db/d1-auth");
cf("d1", "raw", database, "--local", "--sql", sql);

if (process.env.DATABASE_URL) {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const { rowCount } = await db.query(readFileSync(join(root, "db", "seed", "neon-attempts.sql"), "utf8"));
  await db.end();
  console.log(`${rowCount ?? 0} practice marks added for two made-up students.`);
}
