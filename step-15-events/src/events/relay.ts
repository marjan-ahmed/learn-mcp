import { env } from "cloudflare:workers";
import { forTenant } from "../db/tenant";
import { resolveTenantConfig } from "../tenant/config";
import { safeDbErrorFields } from "../tools/errors";
import type { PublishMessage } from "./message";
import { OUTBOX_SQL, RETENTION_DAYS } from "./outbox";

// The outbox relay, run every minute by the cron trigger (cloudflare.config.ts).
//
// It is the safety net behind publishEvents(): a tool commits the order and its
// outbox row, then sends a publish message. If that send fails (the queue
// binding errors, the Worker is stopped right after the commit), the row stays
// with published_at NULL. A minute later the relay finds it and sends the
// publish message again. That is why a failed send after the commit never loses
// an event. If both sends happen, the consumer's duplicate guards absorb it.
//
// It also deletes rows older than the retention window (RETENTION_DAYS).
//
// WHO IT RUNS AS. No person is behind a cron run (book lesson 20.14). It acts
// for each company in turn, setting that company for row-level security
// through forTenant like any request; the connector role still can't see
// across companies. It only re-sends messages and deletes expired rows: it
// never decides who receives an event (the consumer does, with the run-time
// checks). The publish message carries the envelope of the request that
// recorded the event, from the row itself.
//
// Companies come from the organization table in D1 (every company has one).
// Walking every company each minute is fine for a bootcamp's handful of
// companies; with thousands, the relay would read a small "companies with
// unpublished events" list instead.

const STALE_SECONDS = 60; // younger rows are left to publishEvents
const BATCH = 100; // rows per company per run

export async function runOutboxRelay(): Promise<{ companies: number; republished: number }> {
  const { results } = await env.DB.prepare("SELECT id FROM organization ORDER BY id").all<{ id: string }>();
  let republished = 0;
  for (const { id: orgId } of results) {
    try {
      const config = await resolveTenantConfig(orgId);
      const rows = await forTenant({ orgId, databaseBinding: config.databaseBinding }, async (client) => {
        await client.query(OUTBOX_SQL.prune, [orgId, RETENTION_DAYS]);
        const found = await client.query<{ event_id: string; user_id: string; request_id: string }>(OUTBOX_SQL.unpublished, [orgId, STALE_SECONDS, BATCH]);
        return found.rows;
      });
      if (rows.length === 0) continue;
      const messages: { body: PublishMessage }[] = rows.map((r) => ({
        body: { kind: "publish", envelope: { orgId, userId: r.user_id, requestId: r.request_id }, eventId: r.event_id },
      }));
      await env.EVENTS.sendBatch(messages);
      republished += rows.length;
    } catch (err) {
      // One company's database being down must not stop the others.
      console.error(JSON.stringify({ event: "outbox_relay_error", orgId, ...safeDbErrorFields(err) }));
    }
  }
  if (republished > 0) console.log(JSON.stringify({ event: "outbox_relay", identity: "service:outbox-relay", republished }));
  return { companies: results.length, republished };
}
