import type { Client } from "pg";

// Reading and writing a company's plan. Every query runs inside forTenant, so
// row-level security applies too.

export const PAID_PLANS = ["pro", "team"] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];
export type PlanName = "free" | PaidPlan;

export type CompanyPlan = {
  plan: PlanName;
  status: string;
  customerId: string;
  subscriptionId: string;
  // Unix seconds, the units of a Stripe event's `created`.
  lastEventAt: number;
};

export async function readCompanyPlan(client: Client, orgId: string): Promise<CompanyPlan | null> {
  const { rows } = await client.query<CompanyPlan>(
    `SELECT plan, status, stripe_customer_id AS "customerId", stripe_subscription_id AS "subscriptionId",
            extract(epoch FROM last_event_at)::float8 AS "lastEventAt"
       FROM company_plans WHERE org_id = $1`,
    [orgId],
  );
  return rows[0] ?? null;
}

export async function saveCompanyPlan(client: Client, orgId: string, p: CompanyPlan): Promise<void> {
  await client.query(
    `INSERT INTO company_plans (org_id, plan, status, stripe_customer_id, stripe_subscription_id, last_event_at)
     VALUES ($1, $2, $3, $4, $5, to_timestamp($6))
     ON CONFLICT (org_id) DO UPDATE SET
       plan = EXCLUDED.plan, status = EXCLUDED.status, stripe_customer_id = EXCLUDED.stripe_customer_id,
       stripe_subscription_id = EXCLUDED.stripe_subscription_id, last_event_at = EXCLUDED.last_event_at, updated_at = now()`,
    [orgId, p.plan, p.status, p.customerId, p.subscriptionId, p.lastEventAt],
  );
}

// Statuses in which the company has what it paid for. past_due counts: Stripe
// is still retrying the card, and a late payment shouldn't cut a company off.
// If the retries fail, Stripe ends the subscription and the plan becomes Free.
export function keepsPlan(status: string): boolean {
  return status === "active" || status === "trialing" || status === "past_due";
}

// Is there still a subscription at Stripe to change or pay, rather than a new
// one to buy? A second Checkout would charge the company twice.
export function hasOpenSubscription(p: CompanyPlan): boolean {
  return !["canceled", "incomplete", "incomplete_expired"].includes(p.status);
}
