import { env } from "cloudflare:workers";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "../tenant";
import { hasOpenSubscription, readCompanyPlan, type PaidPlan } from "./plans";
import { BillingNotConfigured, stripeClient } from "./stripe";

// Makes the link where a company pays. The card is typed on Stripe's page,
// never in the chat or on this server. Nothing here changes the plan: only the
// signed webhook does (webhook.ts).
//
// The caller has already checked that the user is an admin of the company
// (src/tools/upgrade-plan.ts); the company comes from the verified token.

export type CheckoutLink =
  | { kind: "checkout"; url: string; expiresAt: string }
  // Already paying: Stripe's customer portal changes or cancels the plan.
  | { kind: "portal"; url: string }
  // An enterprise company's plan is a contract, not a subscription.
  | { kind: "contract" };

const LINK_SECONDS = 60 * 60;

export async function createCheckoutLink(tenant: TenantContext, plan: PaidPlan): Promise<CheckoutLink> {
  if (tenant.tier === "enterprise") return { kind: "contract" };
  const { orgId } = tenant;

  const { company, priceId, openSessions } = await forTenant({ orgId }, async (client) => ({
    company: await readCompanyPlan(client, orgId),
    priceId: (await client.query<{ id: string | null }>("SELECT stripe_price_id AS id FROM plans WHERE plan = $1", [plan])).rows[0]?.id,
    openSessions: (
      await client.query<{ session_id: string }>(
        "SELECT session_id FROM checkout_sessions WHERE org_id = $1 AND created_at > now() - interval '1 hour' ORDER BY created_at DESC LIMIT 5",
        [orgId],
      )
    ).rows.map((r) => r.session_id),
  }));

  const stripe = stripeClient();
  const returnTo = (result: "done" | "cancelled") => new URL(`/billing/${result}`, env.BETTER_AUTH_URL).toString();

  if (company && hasOpenSubscription(company)) {
    const portal = await stripe.billingPortal.sessions.create({ customer: company.customerId, return_url: returnTo("done") });
    return { kind: "portal", url: portal.url };
  }
  if (!priceId) throw new BillingNotConfigured(`Plan ${plan} has no Stripe price: run npm run stripe:setup`);

  // Close earlier links, so two admins can't each pay for a subscription.
  // Stripe refuses for one that is already paid or expired, which is fine.
  await Promise.all(openSessions.map((id) => stripe.checkout.sessions.expire(id).catch(() => {})));

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: priceId, quantity: 1 }],
    // A company that paid before keeps its Stripe customer and invoices.
    ...(company ? { customer: company.customerId } : {}),
    success_url: returnTo("done"),
    cancel_url: returnTo("cancelled"),
    expires_at: Math.floor(Date.now() / 1000) + LINK_SECONDS,
    // Labels these sessions in the Stripe dashboard. No company ID and no
    // metadata on purpose: our own record below says whose session it is.
    integration_identifier: "stockroom_plans_qmvtxkzb",
  });
  if (!session.url) throw new Error("Stripe returned a Checkout session without a link");

  // Recorded BEFORE anyone sees the link. If this fails, the link is never
  // shown, so no payment can arrive that we can't match to a company.
  await forTenant({ orgId }, (client) =>
    client.query("INSERT INTO checkout_sessions (org_id, session_id, plan, user_id) VALUES ($1, $2, $3, $4)", [orgId, session.id, plan, tenant.userId]),
  );
  return { kind: "checkout", url: session.url, expiresAt: new Date(session.expires_at * 1000).toISOString() };
}
