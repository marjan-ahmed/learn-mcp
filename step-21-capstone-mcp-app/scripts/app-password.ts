// npm run db:app-password
//
// Gives slate_app a new random password on the database in .env.migrations and
// writes the Worker's local connection string to .env. Nothing is printed.
// For your dev branch: a deployed Hyperdrive config that uses the old password
// stops working, so production's password is set in the Neon console.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import pg from "pg";

const NAME = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set. Put the owner's connection string in .env.migrations (see .env.example).");

const password = randomBytes(24).toString("hex"); // hex, so it is safe inside the quotes below
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query(`ALTER ROLE slate_app PASSWORD '${password}'`);
} finally {
  await client.end();
}

const url = new URL(process.env.DATABASE_URL);
url.username = "slate_app";
url.password = password;
const others = existsSync(".env") ? readFileSync(".env", "utf8").split(/\r?\n/).filter((l) => l !== "" && !l.startsWith(`${NAME}=`)) : [];
writeFileSync(".env", `${[...others, `${NAME}=${url}`].join("\n")}\n`);
console.log("slate_app has a new password, and .env is updated.");
