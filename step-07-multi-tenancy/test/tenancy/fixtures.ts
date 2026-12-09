import { forTenant } from "../../src/db/tenant";
import { createTestUser, type TestUser } from "../auth";
import { deleteCompanies, enterpriseConfigured, requireDatabase, withOwner } from "../neon";

// The two companies of the cross-tenant suite (step 7, TENANCY.md):
//
//   A  shared tier:     no tenants row, so its rows live in the shared dev
//                       branch (HYPERDRIVE), next to every other shared company.
//   B  enterprise tier: a tenants row points it at HYPERDRIVE_ENTERPRISE, so
//                       its rows live in its own dev database.
//
// Each test acts as one company and tries to reach the other. Every row has a
// marker name, so a leak is easy to spot anywhere in a reply: if "Bravo" ever
// shows up in company A's answer, isolation is broken.
//
// The IDs are chosen so they don't overlap: A's customer, product and order
// are 1, B's are 7001. A guessed ID is therefore always "the other company's
// real ID", never one that happens to exist in both.

export const ENTERPRISE_BINDING = "HYPERDRIVE_ENTERPRISE";

export type Marker = { category: string; customer: string; email: string; city: string; product: string };

export const ALPHA: Marker = {
  category: "Alpha Tenancy Gear",
  customer: "Alpha Tenancy Buyer",
  email: "buyer@alpha-tenancy.example",
  city: "Alphaville",
  product: "Alpha Tenancy Widget",
};

export const BRAVO: Marker = {
  category: "Bravo Tenancy Gear",
  customer: "Bravo Tenancy Buyer",
  email: "buyer@bravo-tenancy.example",
  city: "Bravoton",
  product: "Bravo Tenancy Widget",
};

// The ID every one of A's rows uses, and every one of B's.
export const A_ID = 1;
export const B_ID = 7001;
// An ID neither company has, to compare "not found" answers with.
export const NOBODY_ID = 7999;

export type Company = {
  admin: TestUser;
  member: TestUser;
  orgId: string;
  tier: "shared" | "enterprise";
  databaseBinding?: string;
};

export type Companies = { a: Company; b: Company };

// Writes one category, customer, product, order and order line for a company,
// through forTenant as the connector role: the same path a tool takes, so
// row-level security's WITH CHECK also approves each row's company.
async function seed(orgId: string, id: number, marker: Marker, databaseBinding?: string): Promise<void> {
  await forTenant({ orgId, databaseBinding }, async (client) => {
    await client.query(`INSERT INTO categories (org_id, category_id, name) VALUES ($1, $2, $3)`, [orgId, id, marker.category]);
    await client.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, $5)`, [
      orgId,
      id,
      marker.customer,
      marker.email,
      marker.city,
    ]);
    await client.query(`INSERT INTO products (org_id, product_id, category_id, name, price) VALUES ($1, $2, $2, $3, 42)`, [
      orgId,
      id,
      marker.product,
    ]);
    await client.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $2, '2026-11-02')`, [
      orgId,
      id,
    ]);
    await client.query(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $2, 3, 42)`, [
      orgId,
      id,
    ]);
  });
}

// The tenants registry is written by an operator, as the owner. No tool can
// change a company's tier.
async function makeEnterprise(orgId: string): Promise<void> {
  await withOwner((owner) =>
    owner.query(
      `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', $2)
       ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, database_binding = EXCLUDED.database_binding, updated_at = now()`,
      [orgId, ENTERPRISE_BINDING],
    ),
  );
}

// Both companies need real databases. The suite refuses to run half of
// itself: a cross-tenant suite that silently skips the dedicated company
// would report "isolated" without having tried.
export function requireBothDatabases(): void {
  requireDatabase();
  if (!enterpriseConfigured()) {
    throw new Error(
      "The cross-tenant suite needs the enterprise dev database too. Fill in the HYPERDRIVE_ENTERPRISE line in .env and ENTERPRISE_DATABASE_URLS in .env.migrations (see .env.example).",
    );
  }
}

export async function createCompanies(): Promise<Companies> {
  requireBothDatabases();

  const aAdmin = await createTestUser("admin");
  const aMember = await createTestUser("member", aAdmin.orgId);
  const bAdmin = await createTestUser("admin");
  const bMember = await createTestUser("member", bAdmin.orgId);

  const a: Company = { admin: aAdmin, member: aMember, orgId: aAdmin.orgId, tier: "shared" };
  const b: Company = { admin: bAdmin, member: bMember, orgId: bAdmin.orgId, tier: "enterprise", databaseBinding: ENTERPRISE_BINDING };

  await seed(a.orgId, A_ID, ALPHA);
  await makeEnterprise(b.orgId);
  await seed(b.orgId, B_ID, BRAVO, ENTERPRISE_BINDING);
  return { a, b };
}

// Deletes every row the suite made: A's in the shared database, B's in its
// own, then both companies' settings and tenants rows (deleteCompanies does
// those with the owner's connection).
export async function deleteCompaniesOf(companies: Companies | undefined): Promise<void> {
  if (!companies) return;
  await deleteCompanies([companies.a.orgId]);
  await deleteCompanies([companies.b.orgId], ENTERPRISE_BINDING);
}

// Everything in a reply that would show company `other` leaked: its marker
// names and its company and user IDs. Checked against the whole JSON reply,
// text and structured content alike.
export function leaksOf(other: Company, marker: Marker): string[] {
  return [
    marker.category,
    marker.customer,
    marker.email,
    marker.city,
    marker.product,
    other.orgId,
    other.admin.userId,
    other.member.userId,
  ];
}

export function expectNoLeak(reply: unknown, other: Company, marker: Marker): string[] {
  const text = JSON.stringify(reply);
  return leaksOf(other, marker).filter((needle) => text.includes(needle));
}
