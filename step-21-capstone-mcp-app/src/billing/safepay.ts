import { env } from "cloudflare:workers";
import { z } from "zod";

// The payment adapter: the only file that knows Safepay, and the only one that
// reads its keys. It replaces step 20's stripe.ts and has three jobs:
//   createPayment   start a card or Raast payment for a price the server set
//   verifyCallback  check the signature on a webhook's raw body
//   inquire         ask Safepay what really happened to a payment
//
// SANDBOX ONLY. A payment from any other environment is refused below. Going live
// means changing these two lines together with the keys.
const HOST = "https://sandbox.api.getsafepay.com";
const ENVIRONMENT = "sandbox";
export const TEST_MODE = ENVIRONMENT === "sandbox";

const TIMEOUT_MS = 8000;
const QR_MINUTES = 15;

export type Method = "card" | "raast";
// A mobile number registered with Raast, or an IBAN. Sent to Safepay and then
// forgotten: never stored, logged or put in an error.
export type Payer = { identifier_kind: "RAAST_ID" | "IBAN"; identifier: string };

export function paymentsReady(): boolean {
  return Boolean(env.SAFEPAY_API_KEY && env.SAFEPAY_SECRET_KEY && env.SAFEPAY_WEBHOOK_SECRET);
}

// A demo choice: true lets every account pay in the sandbox, so anyone with a
// public Safepay test card gets the paid plan without paying anything. Set it to
// false to keep the sandbox to the SAFEPAY_TESTERS emails. It changes nothing
// once the sandbox lines above point at the live service.
const SANDBOX_OPEN_TO_ALL = true;
export function mayPay(email: string): boolean {
  if (!TEST_MODE || SANDBOX_OPEN_TO_ALL) return true;
  const testers = (env.SAFEPAY_TESTERS ?? "").toLowerCase().split(",").map((e) => e.trim());
  return testers.includes(email.trim().toLowerCase());
}

async function call(method: "GET" | "POST", path: string, body?: unknown, token?: string): Promise<unknown> {
  const response = await fetch(`${HOST}${path}`, {
    method,
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : { "x-sfpy-merchant-secret": env.SAFEPAY_SECRET_KEY }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // Only the status: Safepay's error text can repeat what was sent.
  if (!response.ok) throw new Error(`Safepay answered ${response.status} to ${method} ${path.split("/").slice(0, 4).join("/")}`);
  return response.json();
}

const Created = z.object({ data: z.object({ tracker: z.object({ token: z.string().min(1) }), capabilities: z.record(z.string(), z.unknown()).optional() }) });
const Token = z.object({ data: z.string().min(1) });
const Started = z.object({
  data: z.object({
    tracker: z.object({
      raast_payment: z.object({ expires_at: z.object({ seconds: z.coerce.number() }), qr_code: z.object({ code: z.string().min(1) }).optional() }),
    }),
  }),
});

export type NewPayment = {
  method: Method;
  amountPaisa: number;
  // Our checkout's ID, only so a person can match the two in Safepay's dashboard.
  reference: string;
  // Where Safepay sends the browser after a card payment or a cancel.
  returnUrl: string;
  // Raast only: ask this payer's app for the money instead of making a QR code.
  payer?: Payer;
  // Saves the tracker. It runs before anyone can pay, so a payment can never
  // arrive that we have no record of.
  save: (tracker: string) => Promise<void>;
};
export type StartedPayment = { tracker: string; url?: string; qr?: string; expiresAt?: number };

// Safepay switches Raast on for each merchant account. Until then, card still works.
export class RaastNotEnabled extends Error {
  constructor() {
    super("This Safepay account can't take Raast payments");
  }
}

export async function createPayment(p: NewPayment): Promise<StartedPayment> {
  const created = Created.parse(
    await call("POST", "/order/payments/v3/", {
      merchant_api_key: env.SAFEPAY_API_KEY,
      intent: p.method === "card" ? "CYBERSOURCE" : "RAAST",
      mode: "payment",
      entry_mode: "raw",
      currency: "PKR",
      amount: p.amountPaisa,
      metadata: { source: "slate", order_id: p.reference },
    }),
  ).data;
  const tracker = created.tracker.token;
  if (p.method === "raast" && created.capabilities?.RAAST !== true) throw new RaastNotEnabled();
  await p.save(tracker);
  const token = Token.parse(await call("POST", "/client/passport/v1/token", {})).data;

  if (p.method === "card") {
    const query = new URLSearchParams({ environment: ENVIRONMENT, tracker, tbt: token, source: "hosted", redirect_url: p.returnUrl, cancel_url: p.returnUrl });
    return { tracker, url: `${HOST}/embedded/?${query}` };
  }
  const raast = p.payer ? { kind: "RTP", payer: p.payer, expiry_in_minutes: QR_MINUTES } : { kind: "DYNAMIC_QR", expiry_in_minutes: QR_MINUTES };
  const { raast_payment } = Started.parse(await call("POST", `/order/payments/v3/${encodeURIComponent(tracker)}`, { payload: { raast } }, token)).data.tracker;
  if (!p.payer && !raast_payment.qr_code) throw new Error("Safepay sent no QR code");
  return { tracker, ...(raast_payment.qr_code && !p.payer ? { qr: raast_payment.qr_code.code } : {}), expiresAt: raast_payment.expires_at.seconds * 1000 };
}

const Callback = z.object({ token: z.string().min(1).max(200), type: z.string().min(1).max(100), data: z.object({ tracker: z.string().min(1).max(200) }) });
export type PaymentEvent = { id: string; type: string; tracker: string };

const hexBytes = (hex: string) => new Uint8Array((hex.match(/../g) ?? []).map((b) => parseInt(b, 16)));

// Returns the event, or null when the signature is missing or wrong. The HMAC is
// over the bytes as they arrived: parsing first and writing the JSON out again
// could change them. crypto.subtle.verify compares in constant time.
//
// Only the event's ID, type and tracker are used. Its amount and state are not,
// because inquire() asks Safepay for those.
export async function verifyCallback(rawBody: Uint8Array<ArrayBuffer>, signature: string | null): Promise<PaymentEvent | null> {
  if (!env.SAFEPAY_WEBHOOK_SECRET) throw new Error("SAFEPAY_WEBHOOK_SECRET is not set");
  if (!signature || !/^[0-9a-f]{128}$/i.test(signature)) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.SAFEPAY_WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-512" }, false, ["verify"]);
  if (!(await crypto.subtle.verify("HMAC", key, hexBytes(signature), rawBody))) return null;
  const event = Callback.parse(JSON.parse(new TextDecoder().decode(rawBody)));
  return { id: event.token, type: event.type, tracker: event.data.tracker };
}

const Tracker = z.object({
  token: z.string(),
  environment: z.string(),
  state: z.string(),
  // The two documented answers name the merchant differently.
  client: z.union([z.string(), z.object({ api_key: z.string() })]).optional(),
  purchase_totals: z.object({ quote_amount: z.object({ currency: z.string(), amount: z.number() }) }),
  raast_payment: z.object({ status: z.string() }).optional(),
});
// Safepay's docs show the tracker as `data` on one page and `data.tracker` on another.
const Inquiry = z.object({ data: z.union([z.object({ tracker: Tracker }).transform((d) => d.tracker), Tracker]) });

export type Inquiry = { state: "paid" | "returned" | "open"; amountPaisa: number; attemptFailed: boolean };

const RETURNED = new Set(["TRACKER_REFUNDED", "TRACKER_VOIDED", "TRACKER_REVERSED"]);

// What Safepay says about this payment now. It throws if the answer is about
// another payment, merchant, currency or environment.
export async function inquire(tracker: string): Promise<Inquiry> {
  const t = Inquiry.parse(await call("GET", `/reporter/api/v1/payments/${encodeURIComponent(tracker)}`)).data;
  const merchant = typeof t.client === "string" ? t.client : t.client?.api_key;
  const { currency, amount } = t.purchase_totals.quote_amount;
  if (t.token !== tracker || t.environment !== ENVIRONMENT || currency !== "PKR" || (merchant !== undefined && merchant !== env.SAFEPAY_API_KEY)) {
    throw new Error("Safepay's answer doesn't match this payment");
  }
  return {
    state: t.state === "TRACKER_ENDED" ? "paid" : RETURNED.has(t.state) ? "returned" : "open",
    amountPaisa: amount,
    attemptFailed: ["CANCELLED", "REJECTED", "FAILED"].includes(t.raast_payment?.status ?? ""),
  };
}
