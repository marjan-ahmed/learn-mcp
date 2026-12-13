import { env } from "cloudflare:workers";
import { afterAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { resolveTenantConfig } from "../src/tenant";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import {
  deleteCompanies,
  enterpriseConfigured,
  requireDatabase,
  withEnterpriseOwner,
  withOwner,
} from "./neon";

// Step 7's tenant router: the tenants table says which database a company's
// rows live in, and forTenant follows it. No tool ever names a tier or a
// binding; this file checks the router, and test/query-scope.test.ts checks
// that no tool learns about either.
//
// The enterprise half needs a real second database (see .env.example). Without
// one, those tests skip, so a learner can still run the rest of the suite.

const OWNER = env.TEST_OWNER_DATABASE_URL;
const ENTERPRISE_OWNER = env.TEST_ENTERPRISE_OWNER_DATABASE_URL;

// The database each owner URL points at. Deriving the names keeps the test
// right if a database is renamed, and proves the two really are different.
function databaseOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
}

function databaseName(orgId: string, databaseBinding?: string): Promise<string> {
  return forTenant({ orgId, databaseBinding }, async (client) => {
    const result = await client.query<{ db: string }>("SELECT current_database() AS db");
    return result.rows[0]!.db;
  });
}

// The tenants registry is written by an operator, as the owner: changing a
// tier is not a tool. ON CONFLICT makes a retry safe.
async function setTenantRow(orgId: string, tier: string, databaseBinding: string): Promise<void> {
  await withOwner((owner) =>
    owner.query(
      `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, $2, $3)
       ON CONFLICT (org_id) DO UPDATE
         SET tier = EXCLUDED.tier, database_binding = EXCLUDED.database_binding, updated_at = now()`,
      [orgId, tier, databaseBinding],
    ),
  );
}

async function removeTenantRow(orgId: string): Promise<void> {
  await withOwner((owner) => owner.query("DELETE FROM tenants WHERE org_id = $1", [orgId]));
}

const created: TestUser[] = [];

async function company(role: "admin" | "member" = "admin"): Promise<TestUser> {
  const user = await createTestUser(role);
  created.push(user);
  return user;
}

afterAll(async () => {
  for (const user of created) await removeTenantRow(user.orgId);
}, 60_000);

describe("the tenant router", () => {
  it("uses the shared database when the company has no enterprise binding", async () => {
    requireDatabase();
    const user = await company("member");
    expect(await databaseName(user.orgId)).toBe(databaseOf(OWNER));
  });

  it("uses the enterprise company's own database when the context names that binding", async (ctx) => {
    if (!enterpriseConfigured()) {
      ctx.skip("No enterprise database configured (see .env.example).");
      return;
    }
    const user = await company("member");

    const shared = await databaseName(user.orgId);
    const enterprise = await databaseName(user.orgId, "HYPERDRIVE_ENTERPRISE");
    expect(enterprise).toBe(databaseOf(ENTERPRISE_OWNER));
    expect(enterprise).not.toBe(shared);
  });

  it("reads tier and binding from the tenants table, and defaults to shared", async (ctx) => {
    requireDatabase();
    const user = await company("member");
    expect(await resolveTenantConfig(user.orgId)).toEqual({ tier: "shared", databaseBinding: "HYPERDRIVE" });

    if (!enterpriseConfigured()) {
      ctx.skip("No enterprise database configured (see .env.example).");
      return;
    }
    await setTenantRow(user.orgId, "enterprise", "HYPERDRIVE_ENTERPRISE");
    expect(await resolveTenantConfig(user.orgId)).toEqual({ tier: "enterprise", databaseBinding: "HYPERDRIVE_ENTERPRISE" });
  });

  it("keeps one company's tenants row out of another company's sight", async (ctx) => {
    requireDatabase();
    if (!enterpriseConfigured()) {
      ctx.skip("No enterprise database configured (see .env.example).");
      return;
    }
    const a = await company("member");
    const b = await company("member");
    await setTenantRow(b.orgId, "enterprise", "HYPERDRIVE_ENTERPRISE");

    // Same connector role as a tool, with company A set for the transaction.
    const seen = await forTenant({ orgId: a.orgId }, (client) => client.query("SELECT org_id FROM tenants"));
    expect(seen.rows).toEqual([]);

    const own = await forTenant({ orgId: b.orgId }, (client) => client.query("SELECT org_id FROM tenants"));
    expect(own.rows).toEqual([{ org_id: b.orgId }]);
  });

  it("refuses an unknown binding instead of falling back to the shared database", async () => {
    requireDatabase();
    const user = await company("member");
    await expect(databaseName(user.orgId, "HYPERDRIVE_NOPE")).rejects.toThrow(/No Hyperdrive binding named HYPERDRIVE_NOPE/);
  });

  it("never reads another env value as a database, even if a tenants row names one", async () => {
    requireDatabase();
    const user = await company("member");
    await expect(databaseName(user.orgId, "BETTER_AUTH_SECRET")).rejects.toThrow(/not a Hyperdrive binding name/);
  });

  it("refuses an unknown tier: the tenants table will not even store one", async () => {
    requireDatabase();
    const user = await company("member");
    // The CHECK constraint is the first wall. resolveTenantConfig's own tier
    // check (src/tenant/config.ts) is the second, for a row that got in some
    // other way; either way the lookup never guesses a database.
    await expect(setTenantRow(user.orgId, "silo", "HYPERDRIVE_ENTERPRISE")).rejects.toThrow(/tenants_tier_check/);
    expect(await resolveTenantConfig(user.orgId)).toEqual({ tier: "shared", databaseBinding: "HYPERDRIVE" });
  });

  it("a tool follows the router without knowing the tier", async (ctx) => {
    if (!enterpriseConfigured()) {
      ctx.skip("No enterprise database configured (see .env.example).");
      return;
    }
    const admin = await company("admin");
    const orgId = admin.orgId;

    // One unmistakable customer, product and category, written into the
    // ENTERPRISE database only. Categories come before products (foreign key).
    await withEnterpriseOwner(async (owner) => {
      await owner.query(`INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Router Gear')`, [orgId]);
      await owner.query(
        `INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Router Retail', 'buyer@router.example', 'Routerville')`,
        [orgId],
      );
      await owner.query(`INSERT INTO products (org_id, product_id, category_id, name, price) VALUES ($1, 1, 1, 'Router Widget', 12.50)`, [orgId]);
    });
    await setTenantRow(orgId, "enterprise", "HYPERDRIVE_ENTERPRISE");

    try {
      useToken(admin.token);

      // create_order only knows getTenant(): the router sends these writes to
      // the enterprise database because the tenants row says so.
      const createdOrder = await callTool("create_order", { customer_id: 1, items: [{ product_id: 1, quantity: 2 }] });
      expect(createdOrder.isError).toBeFalsy();
      expect(createdOrder.structuredContent.customer).toBe("Router Retail");
      expect(createdOrder.structuredContent.total).toBe(25);

      // And reads come from the same place.
      const listed = await callTool("list_orders", {});
      expect(listed.isError).toBeFalsy();
      expect(listed.structuredContent.orders).toHaveLength(1);
      expect(listed.structuredContent.orders[0].customer).toBe("Router Retail");

      // Nothing was written to the shared database for this company. This is
      // the leak the router prevents: an enterprise tool quietly using the
      // shared tables would fail this assertion.
      const sharedRows = await withOwner((owner) =>
        owner.query<{ n: string }>("SELECT count(*) AS n FROM orders WHERE org_id = $1", [orgId]),
      );
      expect(sharedRows.rows[0]!.n).toBe("0");
    } finally {
      await deleteCompanies([orgId], "HYPERDRIVE_ENTERPRISE");
    }
  }, 120_000);

  it("a bad binding makes the tool fail, not read someone else's database", async (ctx) => {
    if (!enterpriseConfigured()) {
      ctx.skip("No enterprise database configured (see .env.example).");
      return;
    }
    const admin = await company("admin");
    await setTenantRow(admin.orgId, "enterprise", "HYPERDRIVE_NOPE");
    useToken(admin.token);

    const result = await callTool("list_orders", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("didn't respond");
    expect(result.structuredContent).toBeUndefined();
  });
});
