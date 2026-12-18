import type Stripe from "stripe";
import { writeAudit } from "../audit";
import { STRIPE_WEBHOOK } from "../auth/service";
import { companyForCheckoutSession, companyForSubscription, forTenant } from "../db/tenant";
import { safeDbErrorFields } from "../tools/errors";
import { hasOpenSubscription, keepsPlan, readCompanyPlan, saveCompanyPlan, type PlanName } from "./plans";
import { stripeClient, verifiedEvent } from "./stripe";

// POST /stripe/webhook: the ONLY code that changes a company's plan.
//
// For each event:
//   1. check Stripe's signature (nobody is signed in, so this is the only proof
//      of who is calling);
//   2. find the company from OUR record of the session or subscription. The
//      event's metadata is never read;
//   3. in one transaction for that company, under its lock: skip an event
//      already handled, skip one older than the last applied, otherwise ask
//      Stripe for the subscription as it is NOW and save that.
//
// Why ask Stripe again in step 3: events can arrive in any order, and `created`
// is in whole seconds, so two can tie. The subscription's current state is
// right whichever of them is handled last.
//
// The answer tells Stripe whether to try again: 2xx means done, 5xx means send
// it again later. A failure rolls everything back, the event ID included.

const MAX_BODY_BYTES = 1_000_000;

export async function stripeWebhook(request: Request): Promise<Response> {
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } });
  if (Number(request.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return new Response("Payload Too Large", { status: 413 });

  try {
    const event = await verifiedEvent(await request.text(), request.headers.get("stripe-signature"));
    if (!event) return Response.json({ error: "Invalid signature" }, { status: 400 });
    // Test mode only (stripe.ts). A live event means a misconfigured endpoint.
    if (event.livemode) return Response.json({ error: "This server takes test-mode events only" }, { status: 400 });
    return Response.json({ received: true, outcome: await handleEvent(event) });
  } catch (err) {
    console.error(JSON.stringify({ event: "stripe_webhook_error", ...safeDbErrorFields(err) }));
    return Response.json({ error: "Not processed, send it again" }, { status: 500 });
  }
}

type Outcome = "applied" | "stale" | "unpaid" | "duplicate" | "ignored";

const idOf = (ref: string | { id: string } | null): string | null => (typeof ref === "string" ? ref : (ref?.id ?? null));

async function handleEvent(event: Stripe.Event): Promise<Outcome> {
  let orgId: string | null;
  let subscriptionId: string | null;
  // Some payment methods (a bank debit) finish Checkout days before the money
  // arrives. Then the plan waits for async_payment_succeeded.
  let unpaid = false;

  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object;
      orgId = await companyForCheckoutSession(session.id);
      subscriptionId = idOf(session.subscription);
      unpaid = session.payment_status === "unpaid";
      break;
    }
    // Renewals, failed payments, plan changes and cancellations all change the
    // subscription, so these two cover them.
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      subscriptionId = event.data.object.id;
      orgId = await companyForSubscription(subscriptionId);
      break;
    default:
      return "ignored";
  }

  // Not ours: something else in the same Stripe account, or a subscription
  // event that overtook its Checkout event. The Checkout event reads the
  // subscription's current state, so nothing is lost by skipping it here.
  if (!orgId || !subscriptionId) {
    console.warn(JSON.stringify({ event: "stripe_event_without_company", stripe_event: event.id, type: event.type }));
    return "ignored";
  }
  return applyToCompany(event, orgId, subscriptionId, unpaid);
}

async function applyToCompany(event: Stripe.Event, orgId: string, subscriptionId: string, unpaid: boolean): Promise<Outcome> {
  const started = Date.now();
  // The shared database, always: plans live there, like the tenants table.
  const { outcome, code } = await forTenant({ orgId }, async (client): Promise<{ outcome: Outcome; code: string }> => {
    // One event at a time per company, so two deliveries can't both pass the
    // checks below. Released when the transaction ends.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('stockroom:billing:' || $1))", [orgId]);

    const seen = await client.query("SELECT 1 FROM stripe_events WHERE org_id = $1 AND event_id = $2", [orgId, event.id]);
    if (seen.rows.length > 0) return { outcome: "duplicate", code: "duplicate" };
    const remember = (result: "applied" | "stale" | "unpaid") =>
      client.query(
        "INSERT INTO stripe_events (org_id, event_id, type, outcome, event_created) VALUES ($1, $2, $3, $4, to_timestamp($5))",
        [orgId, event.id, event.type, result, event.created],
      );

    const before = await readCompanyPlan(client, orgId);
    if (before && event.created < before.lastEventAt) {
      await remember("stale");
      return { outcome: "stale", code: "stale" };
    }
    if (unpaid) {
      await remember("unpaid");
      return { outcome: "unpaid", code: "unpaid" };
    }

    const subscription = await stripeClient().subscriptions.retrieve(subscriptionId);
    const customerId = idOf(subscription.customer);
    if (!customerId) throw new Error("The subscription has no customer");

    let plan: PlanName = "free";
    if (keepsPlan(subscription.status)) {
      const prices = subscription.items.data.map((item) => item.price.id);
      const { rows } = await client.query<{ plan: PlanName }>("SELECT plan FROM plans WHERE stripe_price_id = ANY($1::text[])", [prices]);
      // A price we don't know: fail, so it shows up at Stripe and is retried,
      // rather than guessing what a paying company bought.
      if (!rows[0]) throw new Error("The subscription's price matches no plan: run npm run stripe:setup");
      plan = rows[0].plan;
    }

    if (before && hasOpenSubscription(before) && before.subscriptionId !== subscriptionId) {
      // Closing earlier links makes this unlikely, not impossible. A person has
      // to refund one, so say it loudly.
      console.error(JSON.stringify({ event: "stripe_two_subscriptions", org_id: orgId, stripe_event: event.id }));
    }
    await saveCompanyPlan(client, orgId, { plan, status: subscription.status, customerId, subscriptionId, lastEventAt: event.created });
    await remember("applied");
    return { outcome: "applied", code: `plan_${plan}` };
  });

  // The company's audit log says Stripe's webhook did this, not a person.
  await writeAudit({
    orgId,
    actor: STRIPE_WEBHOOK.id,
    actorType: "service",
    tool: "stripe_webhook",
    outcome: "ok",
    code,
    argKeys: [],
    requestId: event.id,
    durationMs: Date.now() - started,
  });
  return outcome;
}
