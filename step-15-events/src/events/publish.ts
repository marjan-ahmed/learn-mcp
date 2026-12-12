import { env } from "cloudflare:workers";
import type { TenantEnvelope } from "../tenant/envelope";
import type { PublishMessage } from "./message";

// The step after the COMMIT: tell the events queue that new outbox rows exist.
//
// Called by create_order, submit_draft and the import consumer once their
// transaction has committed, never inside it (a queue send can't be rolled
// back, so sending before the commit could announce an order that then rolls
// back).
//
// It never throws and never waits on a client: the send only puts a small
// message on the queue (milliseconds), and delivery happens later in the
// consumer. If the send fails, the event is still safe in the outbox, and the
// scheduled relay (src/events/relay.ts) re-sends rows still unpublished after
// a minute. So a failure here is logged, not shown to the user: their order
// is saved either way.
export async function publishEvents(envelope: TenantEnvelope, eventIds: string[]): Promise<void> {
  if (eventIds.length === 0) return;
  const messages: { body: PublishMessage }[] = eventIds.map((eventId) => ({ body: { kind: "publish", envelope, eventId } }));
  try {
    await env.EVENTS.sendBatch(messages);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "events_publish_deferred",
        orgId: envelope.orgId,
        requestId: envelope.requestId,
        count: eventIds.length,
        // The message only: an error from the queue binding holds no secrets,
        // but keep the log line small.
        error: err instanceof Error ? err.message.slice(0, 200) : "unknown",
      }),
    );
  }
}
