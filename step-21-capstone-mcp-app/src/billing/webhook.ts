import { ownerOf } from "../db/tenant";
import { safeDbErrorFields } from "../tools/errors";
import { verifyCallback } from "./safepay";
import { settle } from "./settle";

// POST /billing/safepay/webhook. Nobody is signed in here, so the signature is
// the only proof of who is calling, and it is checked on the raw body before
// anything is read. The org comes from OUR record of the payment, never from the
// event. 2xx tells Safepay we are done; 5xx asks it to send the event again.

const MAX_BODY_BYTES = 100_000;

export async function safepayWebhook(request: Request): Promise<Response> {
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } });
  if (Number(request.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return new Response("Payload Too Large", { status: 413 });
  try {
    const body = new Uint8Array(await request.arrayBuffer());
    if (body.length > MAX_BODY_BYTES) return new Response("Payload Too Large", { status: 413 });
    const event = await verifyCallback(body, request.headers.get("x-sfpy-signature"));
    if (!event) return Response.json({ error: "Invalid signature" }, { status: 400 });
    const who = await ownerOf("payment", event.tracker);
    // Something else in the same Safepay account.
    if (!who) return Response.json({ received: true, outcome: "ignored" });
    return Response.json({ received: true, outcome: (await settle(who, event.tracker, event)).outcome });
  } catch (err) {
    console.error(JSON.stringify({ event: "safepay_webhook_error", ...safeDbErrorFields(err) }));
    return Response.json({ error: "Not processed, send it again" }, { status: 500 });
  }
}
