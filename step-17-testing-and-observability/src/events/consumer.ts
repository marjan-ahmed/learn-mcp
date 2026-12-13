import { env } from "cloudflare:workers";
import { currentRole } from "../auth/caller";
import { forTenant } from "../db/tenant";
import { resolveTenantConfig } from "../tenant/config";
import { safeDbErrorFields } from "../tools/errors";
import { companyEvents } from "./company-events";
import { EventsMessageSchema, type DeliverMessage, type PublishMessage } from "./message";
import { loadEvent, markPublished } from "./outbox";
import { checkWebhookUrl, postSigned, type Fetcher, type Resolver } from "./webhook";
import { withSpan } from "../observability";

// The events queue's consumer (step 15). Cloudflare calls it with batches from
// learn-mcp-step-17-events and from its dead-letter queue.
//
//   publish  -> load the event from the outbox (row-level security for the
//               envelope's company), ask THAT company's CompanyEvents object
//               for its subscribers to this event, send one deliver message
//               each, then mark the row published.
//   deliver  -> one signed POST to one subscriber's webhook.
//
// TENANT ISOLATION. The company comes from the message's tenant envelope,
// which only our own code writes (publishEvents, the relay, this consumer).
// The outbox row is read with that company set for RLS, and the subscribers
// come from that company's own object (companyEvents(envelope)), so an event
// can only ever reach subscribers of the company it belongs to. The deliver
// step checks it once more: the subscription must come from that same object.
//
// DUPLICATES. Queues deliver at least once, so every step is safe to repeat:
//   - publishing twice sends the deliver messages twice, but each deliver
//     checks the object's "delivered" record first and sends nothing the
//     second time;
//   - marking published twice changes nothing;
//   - if a POST succeeded but the ack was lost, the retry finds "delivered".
// The client still gets the same eventId and webhook-id on any repeat that
// slips through (a crash between the POST and markDelivered), so it can drop it.
//
// AUTHORITY AT RUN TIME (AGENTS.md). Right before each POST, the subscriber's
// membership is re-read from D1. A user removed from the company since they
// subscribed gets nothing more, and their subscription is deleted.

export type EventDeps = { fetcher?: Fetcher; resolve?: Resolver };

export async function handleEventsQueue(batch: MessageBatch<unknown>, deps: EventDeps = {}): Promise<void> {
  const deadLetters = batch.queue.endsWith("-dlq");
  for (const msg of batch.messages) {
    try {
      const outcome = deadLetters ? await recordGaveUp(msg.body) : await processEventsMessage(msg.body, deps);
      if (outcome === "retry") {
        // A failed POST: back off 30 s, 1, 2, 4 min (the queue's maxRetries is 4).
        msg.retry({ delaySeconds: Math.min(30 * 2 ** (msg.attempts - 1), 600) });
      } else {
        msg.ack();
      }
      console.log(JSON.stringify({ event: "events_message", queue: batch.queue, outcome, attempts: msg.attempts }));
    } catch (err) {
      // The database, D1 or the object didn't answer: the work is fine, the
      // world was not. Try again later.
      console.error(JSON.stringify({ event: "events_message_retry", queue: batch.queue, attempts: msg.attempts, ...safeDbErrorFields(err) }));
      msg.retry({ delaySeconds: Math.min(30 * 2 ** (msg.attempts - 1), 600) });
    }
  }
}

type Outcome =
  | "bad_message"
  | "published"
  | "unknown_event"
  | "delivered"
  | "already_delivered"
  | "no_subscription"
  | "subscriber_removed"
  | "subscriber_not_admin"
  | "unsafe_url"
  | "gone"
  | "rejected"
  | "retry";

export async function processEventsMessage(raw: unknown, deps: EventDeps = {}): Promise<Outcome> {
  const parsed = EventsMessageSchema.safeParse(raw);
  if (!parsed.success) return "bad_message";
  return parsed.data.kind === "publish" ? publish(parsed.data) : deliver(parsed.data, deps);
}

async function publish(msg: PublishMessage): Promise<Outcome> {
  const { envelope, eventId } = msg;
  const config = await resolveTenantConfig(envelope.orgId);
  const scope = { orgId: envelope.orgId, databaseBinding: config.databaseBinding };

  const event = await forTenant(scope, (client) => loadEvent(client, envelope.orgId, eventId));
  // Deleted by retention, or not this company's: RLS shows nothing either way.
  if (!event) return "unknown_event";

  const subscriptions = await companyEvents(envelope).subscribersFor(event.name);
  if (subscriptions.length > 0) {
    const messages: { body: DeliverMessage }[] = subscriptions.map((subscriptionId) => ({ body: { kind: "deliver", envelope, eventId, subscriptionId } }));
    // sendBatch takes up to 100 messages a call.
    for (let i = 0; i < messages.length; i += 100) await withSpan("queue.send", { "queue.name": "events", "queue.messages": messages.slice(i, i + 100).length }, () => env.EVENTS.sendBatch(messages.slice(i, i + 100)));
  }

  // Only after the deliver messages are on the queue: if the sends above fail,
  // the row stays unpublished and the relay tries again.
  await forTenant(scope, (client) => markPublished(client, envelope.orgId, eventId));
  return "published";
}

async function deliver(msg: DeliverMessage, deps: EventDeps): Promise<Outcome> {
  const { envelope, eventId, subscriptionId } = msg;
  const object = companyEvents(envelope);

  // From this company's own object, so another company's subscription id
  // simply isn't found here.
  const sub = await object.get(subscriptionId);
  if (!sub) return "no_subscription";
  if (await object.wasDelivered(subscriptionId, eventId)) return "already_delivered";

  // Authority at run time: sending company data to a webhook is a consequential
  // action, so the subscriber's role is read from the database NOW, before
  // every delivery. Step 16 (SECURITY.md R5, Marjan's decision): only an admin
  // may have company events sent to a URL, so a removed subscriber AND a
  // demoted one lose the subscription, and nothing is sent.
  const role = await currentRole(sub.userId, envelope.orgId);
  if (role !== "admin") {
    await object.remove(subscriptionId);
    console.log(JSON.stringify({ event: "webhook_subscription_stopped", orgId: envelope.orgId, subscriptionId, reason: role === null ? "removed" : "not_admin" }));
    return role === null ? "subscriber_removed" : "subscriber_not_admin";
  }

  const config = await resolveTenantConfig(envelope.orgId);
  const event = await forTenant({ orgId: envelope.orgId, databaseBinding: config.databaseBinding }, (client) => loadEvent(client, envelope.orgId, eventId));
  if (!event) return "unknown_event";
  if (event.name !== sub.name) return "no_subscription";

  // Checked again before every POST: the name may point somewhere else now.
  const url = await checkWebhookUrl(sub.url, deps.resolve);
  if (!url.ok) {
    await object.remove(subscriptionId);
    return "unsafe_url";
  }

  const outcome = await postSigned({
    url: sub.url,
    secret: sub.secret,
    // The same on every retry of this delivery, so the receiver can drop a repeat.
    webhookId: `msg_${eventId.replaceAll("-", "")}_${subscriptionId.slice(4)}`,
    subscriptionId,
    body: JSON.stringify(event),
    fetcher: deps.fetcher,
  });

  switch (outcome.kind) {
    case "delivered":
      await object.markDelivered(subscriptionId, eventId);
      return "delivered";
    case "gone":
      await object.remove(subscriptionId);
      return "gone";
    case "rejected":
      // A 4xx (or a redirect) won't get better with a retry; count it.
      await object.recordFailure(subscriptionId);
      return "rejected";
    case "retry":
      return "retry";
  }
}

// A deliver message that used up its retries. The event stays in the outbox
// (a polling client still sees it); the subscription's failure count goes up,
// and a webhook that keeps failing is dropped.
async function recordGaveUp(raw: unknown): Promise<"gave_up" | "bad_message"> {
  const parsed = EventsMessageSchema.safeParse(raw);
  if (!parsed.success) return "bad_message";
  if (parsed.data.kind === "deliver") {
    const result = await companyEvents(parsed.data.envelope).recordFailure(parsed.data.subscriptionId);
    console.error(JSON.stringify({ event: "events_delivery_gave_up", orgId: parsed.data.envelope.orgId, subscriptionId: parsed.data.subscriptionId, result }));
  }
  // A publish message in the DLQ: the row is still unpublished, so the relay
  // will send it again.
  return "gave_up";
}
