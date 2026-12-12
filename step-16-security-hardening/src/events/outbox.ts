import type { Client } from "pg";
import type { TenantEnvelope } from "../tenant/envelope";
import { EVENTS, EventEnvelopeSchema, type EventData, type EventEnvelope, type EventName } from "./definitions";

// The transactional outbox (db/neon/0018). Every function here takes the
// pg Client of a transaction someone else opened with forTenant, so the event
// row commits or rolls back WITH the change that caused it. Nothing here opens
// a connection, commits, or talks to a queue: publishing happens after the
// commit (src/events/publish.ts).

// The SQL, exported so a test can check every statement names the company ($1)
// itself, as the rest of the server's queries do (row-level security is the
// second wall, not the only one).
export const OUTBOX_SQL = {
  // ON CONFLICT DO NOTHING on (org_id, dedupe_key): the same change can't make
  // two events. RETURNING gives nothing back for a duplicate, which is how the
  // caller knows there is nothing new to publish.
  insert: `INSERT INTO event_outbox (org_id, name, dedupe_key, payload, user_id, request_id)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6)
           ON CONFLICT (org_id, dedupe_key) DO NOTHING
           RETURNING event_id::text AS event_id`,
  // The company's currency and threshold, read in the order's own transaction.
  // A company with no settings row has the defaults (USD, threshold off).
  // monthly_sales_threshold (0019), not sales_threshold: that one is about a
  // single order.
  settings: `SELECT currency, monthly_sales_threshold::float8 AS monthly_sales_threshold
               FROM company_settings WHERE org_id = $1`,
  // One month's sales, the same sum get_sales_summary uses, including the
  // order this transaction just wrote (a transaction sees its own rows).
  monthTotal: `SELECT coalesce(round(sum(oi.quantity * oi.unit_price), 2), 0)::float8 AS total
                 FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
                WHERE o.org_id = $1
                  AND o.order_date >= to_date($2, 'YYYY-MM')
                  AND o.order_date <  to_date($2, 'YYYY-MM') + interval '1 month'`,
  byId: `SELECT seq::text AS seq, event_id::text AS event_id, name, payload,
                to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at
           FROM event_outbox WHERE org_id = $1 AND event_id = $2::uuid`,
  markPublished: "UPDATE event_outbox SET published_at = now() WHERE org_id = $1 AND event_id = $2::uuid AND published_at IS NULL",
  // Rows after a cursor, oldest first. $3 null = every event name.
  after: `SELECT seq::text AS seq, event_id::text AS event_id, name, payload,
                 to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at
            FROM event_outbox
           WHERE org_id = $1 AND seq > $2::bigint AND ($3::text[] IS NULL OR name = ANY($3::text[]))
           ORDER BY seq
           LIMIT $4`,
  // Where "now" is for a new poller: the company's newest seq (0 if none).
  head: "SELECT coalesce(max(seq), 0)::text AS seq FROM event_outbox WHERE org_id = $1",
  unpublished: `SELECT event_id::text AS event_id, user_id, request_id FROM event_outbox
                 WHERE org_id = $1 AND published_at IS NULL AND occurred_at < now() - make_interval(secs => $2)
                 ORDER BY seq LIMIT $3`,
  prune: "DELETE FROM event_outbox WHERE org_id = $1 AND occurred_at < now() - make_interval(days => $2)",
} as const;

// How long events stay answerable by events/poll and list_recent_events. A
// cursor older than this gets truncated: true (some events are gone).
export const RETENTION_DAYS = 7;

// Records one event. Returns its event ID, or null when this exact change was
// already recorded (dedupe_key taken). The payload is checked against the
// event's own schema first, so a bug can't put a field (say, a phone number)
// into the outbox that the schema leaves out: Zod strips unknown keys.
export async function recordEvent<N extends EventName>(
  client: Client,
  envelope: TenantEnvelope,
  name: N,
  dedupeKey: string,
  data: EventData[N],
): Promise<string | null> {
  const payload = EVENTS[name].payload.parse(data);
  const { rows } = await client.query<{ event_id: string }>(OUTBOX_SQL.insert, [
    envelope.orgId,
    name,
    dedupeKey,
    JSON.stringify(payload),
    envelope.userId,
    envelope.requestId,
  ]);
  return rows[0]?.event_id ?? null;
}

export type OrderForEvents = { order_id: number; order_date: string; customer: string; total: number };

// The events one NEW order causes, written in the order's transaction (called
// by saveOrder after the lines are in). Returns the IDs of the events actually
// recorded, for publishing after the commit.
//
//   order.created            only when `orderCreated` (create_order and
//                            submit_draft; not bulk imports)
//   sales.threshold_reached  when the order's month has reached the company's
//                            threshold and no event for that month and value
//                            exists yet. Imports count here too.
//
// Two orders committing at the same moment can't both "first" cross the line:
// saveOrder already holds the company's order lock (pg_advisory_xact_lock), so
// one sees the other's total; and the unique dedupe_key would stop a second
// row anyway.
export async function recordOrderEvents(
  client: Client,
  envelope: TenantEnvelope,
  order: OrderForEvents,
  opts: { orderCreated: boolean },
): Promise<string[]> {
  const settings = await client.query<{ currency: string; monthly_sales_threshold: number }>(OUTBOX_SQL.settings, [envelope.orgId]);
  const currency = settings.rows[0]?.currency ?? "USD";
  const threshold = settings.rows[0]?.monthly_sales_threshold ?? 0;
  const ids: string[] = [];

  if (opts.orderCreated) {
    const id = await recordEvent(client, envelope, "order.created", `order:${order.order_id}`, {
      order_id: order.order_id,
      order_date: order.order_date,
      total: order.total,
      currency,
      // Capped to the schema's 80 characters rather than refusing the order:
      // the event is a notice, and the full name is one list_orders call away.
      customer_name: order.customer.slice(0, 80),
    });
    if (id) ids.push(id);
  }

  if (threshold > 0) {
    const month = order.order_date.slice(0, 7);
    const total = (await client.query<{ total: number }>(OUTBOX_SQL.monthTotal, [envelope.orgId, month])).rows[0]?.total ?? 0;
    if (total >= threshold) {
      // The threshold value is in the key, so raising it mid-month fires once
      // more for the new value, and the same value never fires twice.
      const id = await recordEvent(client, envelope, "sales.threshold_reached", `threshold:${month}:${threshold.toFixed(2)}`, {
        month,
        total,
        threshold,
        currency,
      });
      if (id) ids.push(id);
    }
  }
  return ids;
}

type Row = { seq: string; event_id: string; name: string; payload: unknown; occurred_at: string };

// An outbox row as the envelope every delivery mode uses. A row that doesn't
// parse (it can't, given the CHECK and the schema check on insert) is dropped
// rather than sent half-formed.
function toEnvelope(row: Row, withCursor: boolean): EventEnvelope | null {
  const parsed = EventEnvelopeSchema.safeParse({
    eventId: row.event_id,
    name: row.name,
    timestamp: row.occurred_at,
    data: row.payload,
    ...(withCursor ? { cursor: encodeCursor(row.seq) } : {}),
  });
  return parsed.success ? parsed.data : null;
}

export async function loadEvent(client: Client, orgId: string, eventId: string): Promise<EventEnvelope | null> {
  const { rows } = await client.query<Row>(OUTBOX_SQL.byId, [orgId, eventId]);
  return rows[0] ? toEnvelope(rows[0], true) : null;
}

export async function markPublished(client: Client, orgId: string, eventId: string): Promise<void> {
  await client.query(OUTBOX_SQL.markPublished, [orgId, eventId]);
}

// --- cursors -----------------------------------------------------------------
//
// Opaque to clients (the spec), but simple underneath: "ev1." + the last seq
// seen. The prefix lets a future format change refuse old cursors cleanly.

export function encodeCursor(seq: string | number): string {
  return `ev1.${seq}`;
}

export function decodeCursor(cursor: string): bigint | null {
  const m = /^ev1\.(\d{1,19})$/.exec(cursor);
  return m ? BigInt(m[1]!) : null;
}

export async function headCursor(client: Client, orgId: string): Promise<string> {
  const { rows } = await client.query<{ seq: string }>(OUTBOX_SQL.head, [orgId]);
  return encodeCursor(rows[0]?.seq ?? "0");
}

// Events after a cursor, for events/poll and list_recent_events. Reads one row
// more than asked, only to know whether there are more.
export async function eventsAfter(
  client: Client,
  orgId: string,
  after: bigint,
  names: EventName[] | null,
  limit: number,
): Promise<{ events: EventEnvelope[]; cursor: string; hasMore: boolean }> {
  const { rows } = await client.query<Row>(OUTBOX_SQL.after, [orgId, after.toString(), names, limit + 1]);
  const page = rows.slice(0, limit);
  const events = page.map((r) => toEnvelope(r, false)).filter((e): e is EventEnvelope => e !== null);
  const last = page.at(-1)?.seq;
  return { events, cursor: encodeCursor(last ?? after.toString()), hasMore: rows.length > limit };
}
