import { env } from "cloudflare:workers";
import Stripe from "stripe";

// The only file that reads the Stripe secrets or loads the Stripe library
// (ARCHITECTURE.md R3). A key that isn't a test-mode key is refused, so a live
// key pasted by mistake can never charge a card.

// Billing can't run yet: a secret is missing or of the wrong kind, or
// `npm run stripe:setup` hasn't stored the prices. The message is for our logs.
export class BillingNotConfigured extends Error {}

export function stripeClient(): Stripe {
  const key = env.STRIPE_SECRET_KEY ?? "";
  if (!/^(rk|sk)_test_/.test(key)) throw new BillingNotConfigured("The Stripe key is missing or is not a test-mode key");
  return new Stripe(key, {
    // fetch is looked up at call time, so the tests can stand in for Stripe.
    httpClient: Stripe.createFetchHttpClient((...args: Parameters<typeof fetch>) => fetch(...args)),
    // The webhook waits for Stripe while it holds the company's lock: give up soon.
    timeout: 10_000,
    maxNetworkRetries: 1,
  });
}

// Checks Stripe's signature over the RAW body (parsing and re-writing the JSON
// would change the bytes) and its timestamp, at most five minutes old. Returns
// null for anything Stripe didn't sign.
export async function verifiedEvent(rawBody: string, signature: string | null): Promise<Stripe.Event | null> {
  const secret = env.STRIPE_WEBHOOK_SECRET ?? "";
  if (!secret.startsWith("whsec_")) throw new BillingNotConfigured("The Stripe webhook signing secret is missing");
  if (!signature) return null;
  try {
    // The Async version: Workers do HMAC with Web Crypto, which is asynchronous.
    return await Stripe.webhooks.constructEventAsync(rawBody, signature, secret);
  } catch (err) {
    if (err instanceof Stripe.errors.StripeSignatureVerificationError) return null;
    throw err;
  }
}
