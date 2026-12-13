import { z } from "zod";
import { forTenant } from "../db/tenant";
import { TierSchema, type Tier } from "./tier";

// Where a company's data lives (TENANCY.md, decisions 4 and 5):
//
//   tier             shared (shared tables + row-level security) or enterprise
//                    (its own Neon database)
//   databaseBinding  the Worker binding that reaches that database. For the
//                    shared tier it is HYPERDRIVE; an enterprise company has a
//                    binding of its own, e.g. HYPERDRIVE_ENTERPRISE. The name
//                    is a binding, never a connection string: the Worker holds
//                    no connection string (step 6).
export type TenantConfig = { tier: Tier; databaseBinding: string };

// A company with no `tenants` row is shared tier (TENANCY.md, decision 5).
// Defaulting to shared means a missing row can only ever show the company its
// own row-level-security filtered data, never another company's database.
const SHARED: TenantConfig = { tier: "shared", databaseBinding: "HYPERDRIVE" };

const RowSchema = z.object({
  tier: z.string(),
  database_binding: z.string().min(1).max(64),
});

// Reads the company's row from the server's own tenant registry. The row is
// under row-level security (db/neon/0008), so the connector role can see only
// the company in the transaction's app.tenant_id; forTenant sets it from the
// verified token, exactly as it does for a tool's queries.
//
// Anything unrecognised fails closed, before any business query runs: an
// unknown tier, a row the schema does not fit, or (in db/client.ts) a binding
// that is not on this Worker. A misconfigured enterprise row must never fall
// back to the shared database, where the company's data is not.
export async function resolveTenantConfig(orgId: string): Promise<TenantConfig> {
  const row = await forTenant({ orgId }, async (client) => {
    const result = await client.query<{ tier: string; database_binding: string }>(
      "SELECT tier, database_binding FROM tenants WHERE org_id = $1",
      [orgId],
    );
    return result.rows[0];
  });

  if (!row) return { ...SHARED };

  const parsed = RowSchema.safeParse(row);
  if (!parsed.success) {
    throw new Error(`The tenants row for company ${orgId} is not usable. Refusing to guess where its data lives.`);
  }

  const tier = TierSchema.safeParse(parsed.data.tier);
  if (!tier.success) {
    throw new Error(`Company ${orgId} has an unknown tier in the tenants table. Refusing to guess where its data lives.`);
  }

  return { tier: tier.data, databaseBinding: parsed.data.database_binding };
}
