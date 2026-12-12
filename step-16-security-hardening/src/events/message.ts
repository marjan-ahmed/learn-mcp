import { z } from "zod";
import { TenantEnvelopeSchema } from "../tenant/envelope";

// What goes on the events queue (learn-mcp-step-16-events). One place, so the
// producers (publish.ts, relay.ts) and the consumer (consumer.ts) can't drift.
//
// A message carries IDs and the step 7 tenant envelope, never the event's data:
// the consumer reads the event back from the outbox under row-level security
// for envelope.orgId, so a message can't smuggle in data the outbox doesn't hold.
//
// Two kinds, because a fan-out has two jobs with different failure rules:
//   publish  "event X happened": find this company's webhook subscribers and
//            make one deliver message each, then mark the row published.
//   deliver  "send event X to subscription S": one POST, retried on its own,
//            so one slow or broken webhook never delays or repeats another's.
export const PublishMessageSchema = z.object({
  kind: z.literal("publish"),
  envelope: TenantEnvelopeSchema,
  eventId: z.uuid(),
});

export const DeliverMessageSchema = z.object({
  kind: z.literal("deliver"),
  envelope: TenantEnvelopeSchema,
  eventId: z.uuid(),
  subscriptionId: z.string().regex(/^sub_[0-9a-f]{32}$/),
});

export const EventsMessageSchema = z.discriminatedUnion("kind", [PublishMessageSchema, DeliverMessageSchema]);
export type PublishMessage = z.infer<typeof PublishMessageSchema>;
export type DeliverMessage = z.infer<typeof DeliverMessageSchema>;
export type EventsMessage = z.infer<typeof EventsMessageSchema>;
