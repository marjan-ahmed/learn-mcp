import { exports } from "cloudflare:workers";
import { vi } from "vitest";

// Safepay's side, played by the tests. Only Safepay's sandbox host is answered
// here; anything else goes out as usual. The shapes are the ones in Safepay's docs.

const HOST = "https://sandbox.api.getsafepay.com";
const MERCHANT = "sec_test-merchant";
const WEBHOOK_SECRET = "test-only-safepay-webhook-secret";
export const ORIGIN = "http://localhost:8787";

export type Tracker = { token: string; intent: string; amount: number; currency: string; environment: string; client: string; state: string; raast?: string };
export const safepay = {
  trackers: new Map<string, Tracker>(),
  calls: [] as { method: string; path: string; headers: Headers; body: any }[],
  down: false,
  raastEnabled: true,
};

export function fakeSafepay(): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input as RequestInfo, init);
    if (!request.url.startsWith(HOST)) return real(input as RequestInfo, init);
    const path = request.url.slice(HOST.length);
    const text = await request.text();
    const body = text ? JSON.parse(text) : undefined;
    safepay.calls.push({ method: request.method, path, headers: request.headers, body });
    if (safepay.down) return new Response("down", { status: 503 });
    if (path === "/client/passport/v1/token") return Response.json({ data: "tbt-test" });
    if (path === "/order/payments/v3/") {
      const token = `track_${crypto.randomUUID()}`;
      safepay.trackers.set(token, { token, intent: body.intent, amount: body.amount, currency: body.currency, environment: "sandbox", client: MERCHANT, state: "TRACKER_STARTED" });
      return Response.json({ data: { tracker: { token }, capabilities: { CYBERSOURCE: true, RAAST: safepay.raastEnabled } } });
    }
    const t = safepay.trackers.get(decodeURIComponent(path.split("/").pop()!));
    if (!t) return new Response("not found", { status: 404 });
    if (request.method === "POST") {
      t.raast = "INITIATED";
      const qr = body.payload.raast.kind === "DYNAMIC_QR" ? { qr_code: { code: `raast-qr-${t.token}` } } : {};
      return Response.json({ data: { tracker: { raast_payment: { status: "INITIATED", expires_at: { seconds: Math.floor(Date.now() / 1000) + 900 }, ...qr } } } });
    }
    return Response.json({
      data: {
        tracker: {
          token: t.token, environment: t.environment, state: t.state, client: t.client,
          purchase_totals: { quote_amount: { currency: t.currency, amount: t.amount } },
          ...(t.raast ? { raast_payment: { status: t.raast } } : {}),
        },
      },
    });
  });
}

export async function sign(body: string, secret = WEBHOOK_SECRET): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const eventBody = (tracker: string, type = "payment.succeeded", id = `evt_${crypto.randomUUID()}`, data: object = {}) =>
  JSON.stringify({ token: id, version: "2.0.0", type, data: { tracker, ...data } });

export async function deliver(body: string, signature?: string | null): Promise<Response> {
  const header = signature === undefined ? await sign(body) : signature;
  return exports.default.fetch(new Request(`${ORIGIN}/billing/safepay/webhook`, { method: "POST", body, headers: header === null ? {} : { "x-sfpy-signature": header } }));
}

export const pay = (id: string, body: object, origin = ORIGIN) =>
  exports.default.fetch(new Request(`${ORIGIN}/pay/${id}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin } }));
export const payGet = (path: string) => exports.default.fetch(new Request(`${ORIGIN}/pay/${path}`));
