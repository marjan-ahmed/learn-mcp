import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withClient } from "../src/db/client";
import { requireDatabase } from "./neon";

// The Worker's database role (db/neon/0006). Row-level security is only as
// strong as the role it applies to: a role with BYPASSRLS skips every policy,
// and a role that can change the schema can switch the policies off. So these
// tests fail the build if stockroom_app ever gains either power.

// Reads the role from outside, as the owner (.env.migrations), so the answer
// doesn't depend on what the role itself is allowed to see.
async function roleAttributes() {
  const owner = new Client({ connectionString: env.TEST_OWNER_DATABASE_URL });
  owner.on("error", () => {});
  await owner.connect();
  try {
    const { rows } = await owner.query<{
      rolbypassrls: boolean;
      rolsuper: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
      in_neon_superuser: boolean;
    }>(
      `SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb,
              pg_has_role(oid, 'neon_superuser', 'MEMBER') AS in_neon_superuser
       FROM pg_roles WHERE rolname = 'stockroom_app'`,
    );
    return rows[0];
  } finally {
    await owner.end().catch(() => {});
  }
}

// Runs one statement as the Worker would and returns the Postgres error code.
// Always inside a transaction that is rolled back, so even if a privilege were
// wrongly granted, the statement (a DROP, a TRUNCATE) never takes effect.
async function errorCodeOf(sql: string): Promise<string | undefined> {
  return withClient(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query(sql);
      return undefined;
    } catch (err) {
      return (err as { code?: string }).code;
    } finally {
      await client.query("ROLLBACK");
    }
  });
}

describe("the connector role (stockroom_app)", () => {
  it("exists and has no BYPASSRLS", async () => {
    requireDatabase();
    const role = await roleAttributes();
    expect(role, "stockroom_app is missing: run npm run db:migrate").toBeDefined();
    expect(role.rolbypassrls).toBe(false);
  });

  it("is not a superuser, can't create roles or databases, and isn't in neon_superuser", async () => {
    requireDatabase();
    const role = await roleAttributes();
    expect(role.rolsuper).toBe(false);
    expect(role.rolcreaterole).toBe(false);
    expect(role.rolcreatedb).toBe(false);
    expect(role.in_neon_superuser).toBe(false);
  });

  it("is who the Worker logs in as through the HYPERDRIVE binding", async () => {
    requireDatabase();
    // Also proves the tests reach Neon through env.HYPERDRIVE, with the local
    // address from .env and none in cloudflare.config.ts.
    const user = await withClient(async (client) => (await client.query<{ u: string }>("SELECT current_user AS u")).rows[0].u);
    expect(user).toBe("stockroom_app");
  });

  it("can read business rows", async () => {
    requireDatabase();
    expect(await errorCodeOf("SELECT count(*) FROM orders")).toBeUndefined();
  });

  it("can't change the schema", async () => {
    requireDatabase();
    // 42501 = insufficient_privilege.
    expect(await errorCodeOf("CREATE TABLE public.not_allowed (id int)")).toBe("42501");
    expect(await errorCodeOf("ALTER TABLE orders ADD COLUMN not_allowed int")).toBe("42501");
    expect(await errorCodeOf("DROP TABLE order_items")).toBe("42501");
  });

  it("can't TRUNCATE or read the migration bookkeeping", async () => {
    requireDatabase();
    expect(await errorCodeOf("TRUNCATE order_items")).toBe("42501");
    expect(await errorCodeOf("SELECT * FROM schema_migrations")).toBe("42501");
  });
});
