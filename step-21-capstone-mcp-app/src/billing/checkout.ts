import { env } from "cloudflare:workers";
import { forTenant, type Self } from "../db/tenant";
import { planRow, type PaidPlan } from "./plans";
import { createPayment, type Method, type Payer, type StartedPayment } from "./safepay";

// What a student asked to buy. The price comes from the plans table and is saved
// with the checkout, so nothing a chat or a browser sends can change it.

const MAX_TRIES = 10;

export type Checkout = { id: string; url: string; name: string; seats: number; amountPaisa: number; expiresAt: string };

export const payUrl = (id: string) => `${env.BETTER_AUTH_URL}/pay/${id}`;

export async function createCheckout(who: Self, plan: PaidPlan, seats: number): Promise<Checkout> {
  return forTenant(who, async (c) => {
    const { name, price_paisa } = await planRow(c, plan);
    const { rows } = await c.query<{ checkout_id: string; expires_at: Date }>(
      "INSERT INTO checkouts (org_id, user_id, plan, seats, amount_paisa) VALUES ($1, $2, $3, $4, $5) RETURNING checkout_id, expires_at",
      [who.orgId, who.userId, plan, seats, price_paisa * seats],
    );
    const { checkout_id: id, expires_at } = rows[0]!;
    return { id, url: payUrl(id), name, seats, amountPaisa: price_paisa * seats, expiresAt: new Date(expires_at).toISOString() };
  });
}

export type CheckoutState = { plan: PaidPlan; name: string; days: number; seats: number; amountPaisa: number; paid: boolean; expired: boolean; tries: number };

export async function readCheckout(who: Self, id: string): Promise<CheckoutState | null> {
  return forTenant(who, async (c) => {
    const { rows } = await c.query<CheckoutState>(
      `SELECT k.plan, p.name, p.days, k.seats, k.amount_paisa AS "amountPaisa", k.expires_at <= now() AS expired,
              EXISTS (SELECT 1 FROM payments y WHERE y.checkout_id = k.checkout_id AND y.status = 'paid') AS paid,
              (SELECT count(*)::int FROM payments y WHERE y.checkout_id = k.checkout_id) AS tries
         FROM checkouts k JOIN plans p USING (plan) WHERE k.checkout_id = $1 AND k.org_id = $2`,
      [id, who.orgId],
    );
    return rows[0] ?? null;
  });
}

// Starts one try at paying. The try is saved before anyone can pay it.
export async function startPayment(who: Self, id: string, checkout: CheckoutState, method: Method, payer?: Payer): Promise<StartedPayment | "closed"> {
  if (checkout.paid || checkout.expired || checkout.tries >= MAX_TRIES) return "closed";
  return createPayment({
    method,
    amountPaisa: checkout.amountPaisa,
    reference: id,
    returnUrl: `${payUrl(id)}?back=1`,
    ...(payer ? { payer } : {}),
    save: async (tracker) => {
      await forTenant(who, (c) => c.query("INSERT INTO payments (tracker, checkout_id, org_id, user_id, method) VALUES ($1, $2, $3, $4, $5)", [tracker, id, who.orgId, who.userId, method]));
    },
  });
}
