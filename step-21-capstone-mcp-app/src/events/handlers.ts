import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { argKeysOf, writeAudit } from "../audit";
import { forTenant } from "../db/tenant";
import { userState } from "../state/user-state";
import { getTenant } from "../tenant";
import { rateLimitMessage } from "../tools/rate-limit";
import { MAX_TTL_MS, companyEvents } from "./company-events";
import { EVENTS, EVENTS_EXTENSION_ID, EventNameSchema, eventDescriptors, type EventName } from "./definitions";
import { decodeCursor, eventsAfter, headCursor } from "./outbox";
import { checkWebhookUrl, parseWebhookSecret, verifyEndpoint } from "./webhook";

// The Events extension's methods (io.modelcontextprotocol/events, Beta). The
// SDK has no server helper for them yet, so, as with Tasks in step 14, they are
// plain request handlers registered on each request's fresh server.
//
//   events/list         the two event descriptors (src/events/definitions.ts)
//   events/poll         events after a cursor, read from the outbox
//   events/subscribe    create or refresh a webhook subscription
//   events/unsubscribe  end one
//   events/stream       (push) not served yet; the descriptors don't offer it,
//                       so a client never asks, and the SDK answers -32601.
//
// Every handler takes the company and user from getTenant() (the verified
// token), never from params. `arguments` is checked against each event's
// strict, empty schema, so an argument such as { orgId } is refused, not ignored.

const POLL_MAX_EVENTS = 50;
const NEXT_POLL_MS = 30_000;

const argsFor = (name: EventName, args: unknown) => {
  const parsed = EVENTS[name].arguments.safeParse(args ?? {});
  if (!parsed.success) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, `${name} takes no subscription arguments; your company comes from your sign-in.`);
  }
};

const pollParams = z.object({
  name: EventNameSchema,
  arguments: z.unknown().optional(),
  cursor: z.string().max(100).nullable().optional(),
  // Step 16: bounded. Nothing older than a subscription can live is kept anyway.
  maxAgeMs: z.number().int().nonnegative().max(MAX_TTL_MS).optional(),
  maxEvents: z.number().int().min(1).max(POLL_MAX_EVENTS).optional(),
});

const subscribeParams = z.object({
  name: EventNameSchema,
  arguments: z.unknown().optional(),
  delivery: z.object({
    // The beta spec's example has mode: "webhook"; the SEP's normative text
    // doesn't. Accept both, and refuse any other mode.
    mode: z.literal("webhook").optional(),
    url: z.string().min(1).max(2000),
    // Its format (whsec_ + 24 to 64 random bytes) is checked by
    // parseWebhookSecret, with a clearer message than a schema could give.
    secret: z.string().min(1).max(200),
  }),
  cursor: z.string().max(100).nullable().optional(),
  maxAgeMs: z.number().int().nonnegative().max(MAX_TTL_MS).optional(),
  // A longer ttl is still clamped to MAX_TTL_MS by the Durable Object; this
  // only refuses nonsense (a value past what a Date can hold).
  ttlMs: z.number().int().positive().max(365 * 24 * 60 * 60 * 1000).nullable().optional(),
});

const unsubscribeParams = z.object({
  name: EventNameSchema,
  arguments: z.unknown().optional(),
  // Step 16: only the url is read; anything else a client sends (its secret,
  // say) is dropped here instead of passed along.
  delivery: z.object({ url: z.string().min(1).max(2000) }),
});

export function attachEvents(mcp: McpServer): void {
  const server = mcp.server;
  server.registerCapabilities({ extensions: { [EVENTS_EXTENSION_ID]: {} } });

  server.setRequestHandler("events/list", { params: z.object({ cursor: z.string().max(100).optional() }).optional() }, async () => {
    // Two events: one page, no nextCursor.
    return { resultType: "complete", events: eventDescriptors() };
  });

  // Poll needs no stored subscription: the cursor IS the client's place.
  // cursor null = "start from now": no events, just the cursor to come back with.
  server.setRequestHandler("events/poll", { params: pollParams }, async ({ name, arguments: args, cursor, maxEvents }) => {
    argsFor(name, args);
    const tenant = getTenant();
    return forTenant(tenant, async (client) => {
      if (cursor === null || cursor === undefined) {
        return { resultType: "complete", events: [], cursor: await headCursor(client, tenant.orgId), truncated: false, hasMore: false, nextPollMs: NEXT_POLL_MS };
      }
      const after = decodeCursor(cursor);
      if (after === null) {
        // Not one of ours (or an old format): restart from now and say events
        // may have been missed, rather than guessing.
        return { resultType: "complete", events: [], cursor: await headCursor(client, tenant.orgId), truncated: true, hasMore: false, nextPollMs: NEXT_POLL_MS };
      }
      const page = await eventsAfter(client, tenant.orgId, after, [name], maxEvents ?? POLL_MAX_EVENTS);
      return {
        resultType: "complete",
        events: page.events,
        cursor: page.cursor,
        truncated: false,
        hasMore: page.hasMore,
        nextPollMs: NEXT_POLL_MS,
      };
    });
  });

  server.setRequestHandler("events/subscribe", { params: subscribeParams }, audited("events/subscribe", async ({ name, arguments: args, delivery, ttlMs }) => {
    argsFor(name, args);
    const tenant = getTenant();

    // Authorization first, before any check that reveals anything.
    // Step 16 (SECURITY.md R5, Marjan's decision): a webhook sends the
    // company's order events to a URL outside our control, so only an admin may
    // add one. The role was read from the database on this request; the
    // consumer reads it again before every delivery. Members can still poll.
    if (tenant.role !== "admin") {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidRequest,
        "403 Forbidden: only company admins can send company events to a webhook. Ask an admin to add it, or use events/poll or list_recent_events.",
      );
    }

    // Step 16 (R8): each new webhook is verified and stored, so subscribing is
    // limited per user (src/state/user-state.ts RATE_LIMITS.subscribe).
    const slot = await userState(tenant).takeSlot("subscribe");
    if (!slot.ok) {
      throw new ProtocolError(ProtocolErrorCode.InvalidRequest, rateLimitMessage("subscribe", "events/subscribe", slot.retryAfterSeconds));
    }

    if (!parseWebhookSecret(delivery.secret)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'delivery.secret must be "whsec_" followed by base64 of 24 to 64 random bytes.');
    }
    const url = await checkWebhookUrl(delivery.url);
    if (!url.ok) throw new ProtocolError(ProtocolErrorCode.InvalidParams, url.reason);

    // Prove the endpoint wants our events before storing anything (only the
    // first time: a refresh of a subscription that exists skips it).
    const object = companyEvents(tenant);
    if (!(await isRefresh(tenant, name, delivery.url)) &&!(await verifyEndpoint(delivery.url, delivery.secret))) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        "The webhook endpoint didn't answer the verification challenge. It must reply 2xx with the challenge it was sent.",
      );
    }

    // null asks for no expiry; this server grants at most a day, and
    // refreshBefore (the server's answer) is what counts.
    const saved = await object.subscribe({ userId: tenant.userId, name, url: delivery.url, secret: delivery.secret, ttlMs: ttlMs ?? MAX_TTL_MS });
    if (!saved) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Your company has reached its limit of webhook subscriptions. Remove one first.");

    const cursor = await forTenant(tenant, (client) => headCursor(client, tenant.orgId));
    return { resultType: "complete", id: saved.id, refreshBefore: new Date(saved.expiresAt).toISOString(), cursor, truncated: false };
  }));

  server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, audited("events/unsubscribe", async ({ name, arguments: args, delivery }) => {
    argsFor(name, args);
    const tenant = getTenant();
    // Only the caller's own subscription; unknown ones are acknowledged too,
    // so the answer doesn't reveal colleagues' subscriptions.
    await companyEvents(tenant).unsubscribe(tenant.userId, name, delivery.url);
    return { resultType: "complete" };
  }));
}

// Step 16 (R9): subscribing and unsubscribing a webhook are audited like a
// tool call (src/audit.ts): who, which method, when, the outcome. The URL and
// secret are never stored, only the names of the params sent.
function audited<P extends Record<string, unknown>, R>(method: string, fn: (params: P) => Promise<R>): (params: P) => Promise<R> {
  return async (params) => {
    const started = Date.now();
    const tenant = getTenant();
    const row = {
      orgId: tenant.orgId,
      databaseBinding: tenant.databaseBinding,
      actor: tenant.userId,
      actorType: "user" as const,
      tool: method,
      argKeys: argKeysOf(params),
      requestId: tenant.requestId,
    };
    try {
      const result = await fn(params);
      await writeAudit({ ...row, outcome: "ok", code: null, durationMs: Date.now() - started });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      const code = !(err instanceof ProtocolError) ? "exception" : /403 Forbidden/.test(message) ? "forbidden" : /reached the limit/.test(message) ? "rate_limited" : "invalid";
      await writeAudit({ ...row, outcome: code === "exception" ? "error" : "refused", code, durationMs: Date.now() - started });
      throw err;
    }
  };
}

// Does this user already have this (name, url) subscription? Then subscribing
// again is a refresh, and the endpoint was verified the first time.
async function isRefresh(tenant: { orgId: string; userId: string }, name: EventName, url: string): Promise<boolean> {
  const object = companyEvents(tenant);
  for (const id of await object.subscribersFor(name)) {
    const sub = await object.get(id);
    if (sub && sub.userId === tenant.userId && sub.url === url) return true;
  }
  return false;
}
