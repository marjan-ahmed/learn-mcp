import { DurableObject, env } from "cloudflare:workers";
import { companyObjectName } from "../tenant/names";
import type { EventName } from "./definitions";

// One company's webhook subscriptions and delivery record (step 15).
//
// WHY ONE OBJECT PER COMPANY (the trade-off is written up in NOTES.md)
// Both events are company-wide: sales.threshold_reached is about the whole
// company, and every member may hear order.created. Delivering one means
// finding every subscriber in the company. With one object per company that is
// one call to one object. With subscriptions in each user's UserState object
// (step 11), the consumer would need a list of the company's subscribed users
// kept somewhere else, and a call to each of their objects per event.
// The cost: this object holds every member's subscriptions, so it must check
// the user on every change (unsubscribe only your own), and its traffic grows
// with the company. For Stockroom's customers, small distributors, that is tiny.
//
// Its name comes from the company ID alone (org:<orgId>:events), built by the
// tenant helper from a verified token or a queue message's tenant envelope. A
// company's subscribers can therefore only ever be reached through that
// company's object: delivering an event to another company's subscriber would
// need the wrong object, not a wrong row.
//
// What it does NOT hold: the events themselves (Neon's outbox is the record),
// and anything for poll delivery, which needs no stored subscription.
//
// Everything is in this.ctx.storage (SQLite), never in a class field: the
// object can be evicted between any two calls.

export type Subscription = {
  id: string;
  userId: string;
  name: EventName;
  url: string;
  secret: string;
  expiresAt: number; // ms since epoch
  failures: number; // deliveries that used up every retry, in a row
};

type SubRow = { id: string; user_id: string; name: string; url: string; secret: string; expires_at: number; failures: number };

// The longest a webhook subscription lives without a refresh. The extension
// suggests "a few minutes up to about a day"; a client refreshes by calling
// events/subscribe again with the same name and URL.
export const MAX_TTL_MS = 24 * 60 * 60 * 1000;
export const MIN_TTL_MS = 60 * 1000;
// A webhook that failed this many deliveries in a row (each after all its
// retries) is dropped, so a dead endpoint doesn't cost retries forever.
export const MAX_FAILURES = 10;
// How long "already delivered" is remembered: past the outbox retention, so a
// re-published old event is still recognised.
const DELIVERED_TTL_MS = 8 * 24 * 60 * 60 * 1000;
// A company can't fill the object (or our outgoing traffic) without limit.
export const MAX_SUBSCRIPTIONS = 100;

export class CompanyEvents extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        id         TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL,
        name       TEXT NOT NULL,
        url        TEXT NOT NULL,
        secret     TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        failures   INTEGER NOT NULL DEFAULT 0,
        UNIQUE (user_id, url, name)
      );
      CREATE TABLE IF NOT EXISTS delivered (
        subscription_id TEXT NOT NULL,
        event_id        TEXT NOT NULL,
        at              INTEGER NOT NULL,
        PRIMARY KEY (subscription_id, event_id)
      );
    `);
  }

  // Creates or refreshes a subscription. The key is (user, url, name), as the
  // extension defines it, so subscribing again is the refresh: same id, new
  // expiry, new secret. Returns null when the company is at its limit.
  async subscribe(input: { userId: string; name: EventName; url: string; secret: string; ttlMs: number }): Promise<{ id: string; expiresAt: number } | null> {
    const now = Date.now();
    this.pruneExpired(now);
    const ttl = Math.min(Math.max(input.ttlMs, MIN_TTL_MS), MAX_TTL_MS);
    const expiresAt = now + ttl;
    const [existing] = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM subscriptions WHERE user_id = ? AND url = ? AND name = ?", input.userId, input.url, input.name)
      .toArray();
    if (existing) {
      this.ctx.storage.sql.exec("UPDATE subscriptions SET secret = ?, expires_at = ? WHERE id = ?", input.secret, expiresAt, existing.id);
      await this.scheduleCleanup();
      return { id: existing.id, expiresAt };
    }
    const [{ n }] = this.ctx.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM subscriptions").toArray() as [{ n: number }];
    if (n >= MAX_SUBSCRIPTIONS) return null;
    // Random, not derived from the URL: the id is only a routing handle sent in
    // the X-MCP-Subscription-Id header, and must not reveal anything.
    const id = `sub_${crypto.randomUUID().replaceAll("-", "")}`;
    this.ctx.storage.sql.exec(
      "INSERT INTO subscriptions (id, user_id, name, url, secret, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      input.userId,
      input.name,
      input.url,
      input.secret,
      expiresAt,
    );
    await this.scheduleCleanup();
    return { id, expiresAt };
  }

  // Only the user's own subscription: a member can't cancel a colleague's.
  async unsubscribe(userId: string, name: EventName, url: string): Promise<boolean> {
    const cursor = this.ctx.storage.sql.exec("DELETE FROM subscriptions WHERE user_id = ? AND url = ? AND name = ?", userId, url, name);
    return cursor.rowsWritten > 0;
  }

  // The live subscriptions for one event, for the publish step's fan-out.
  async subscribersFor(name: EventName): Promise<string[]> {
    this.pruneExpired(Date.now());
    return this.ctx.storage.sql.exec<{ id: string }>("SELECT id FROM subscriptions WHERE name = ? ORDER BY id", name).toArray().map((r) => r.id);
  }

  async get(id: string): Promise<Subscription | null> {
    const [row] = this.ctx.storage.sql.exec<SubRow>("SELECT * FROM subscriptions WHERE id = ?", id).toArray();
    if (!row || row.expires_at <= Date.now()) return null;
    return { id: row.id, userId: row.user_id, name: row.name as EventName, url: row.url, secret: row.secret, expiresAt: row.expires_at, failures: row.failures };
  }

  async remove(id: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM subscriptions WHERE id = ?", id);
  }

  // The consumer-side duplicate guard: a deliver message that arrives twice
  // (queues deliver at least once) sends one POST, not two.
  async wasDelivered(subscriptionId: string, eventId: string): Promise<boolean> {
    return this.ctx.storage.sql.exec("SELECT 1 FROM delivered WHERE subscription_id = ? AND event_id = ?", subscriptionId, eventId).toArray().length > 0;
  }

  async markDelivered(subscriptionId: string, eventId: string): Promise<void> {
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO delivered (subscription_id, event_id, at) VALUES (?, ?, ?)",
      subscriptionId,
      eventId,
      Date.now(),
    );
    this.ctx.storage.sql.exec("UPDATE subscriptions SET failures = 0 WHERE id = ?", subscriptionId);
  }

  // A delivery that used up all its retries. After MAX_FAILURES in a row the
  // subscription is dropped; the client finds out when its next refresh is
  // treated as a new subscription (and re-verified).
  async recordFailure(subscriptionId: string): Promise<"kept" | "dropped"> {
    this.ctx.storage.sql.exec("UPDATE subscriptions SET failures = failures + 1 WHERE id = ?", subscriptionId);
    const [row] = this.ctx.storage.sql.exec<{ failures: number }>("SELECT failures FROM subscriptions WHERE id = ?", subscriptionId).toArray();
    if (row && row.failures >= MAX_FAILURES) {
      await this.remove(subscriptionId);
      return "dropped";
    }
    return "kept";
  }

  private pruneExpired(now: number): void {
    this.ctx.storage.sql.exec("DELETE FROM subscriptions WHERE expires_at <= ?", now);
  }

  private async scheduleCleanup(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 60 * 60 * 1000);
  }

  // Hourly while there is anything to clean: expired subscriptions and old
  // delivery records go, so the object doesn't grow forever.
  async alarm(): Promise<void> {
    const now = Date.now();
    this.pruneExpired(now);
    this.ctx.storage.sql.exec("DELETE FROM delivered WHERE at <= ?", now - DELIVERED_TTL_MS);
    const left = this.ctx.storage.sql.exec<{ n: number }>("SELECT (SELECT count(*) FROM subscriptions) + (SELECT count(*) FROM delivered) AS n").toArray()[0]?.n ?? 0;
    if (left > 0) await this.ctx.storage.setAlarm(now + 60 * 60 * 1000);
  }
}

// The only way the server reaches a CompanyEvents object. It takes a tenant
// context or envelope (built from the verified token or carried by a queue
// message), never a name or ID from a tool argument.
export function companyEvents(scope: { orgId: string }): DurableObjectStub<CompanyEvents> {
  const namespace = env.COMPANY_EVENTS as DurableObjectNamespace<CompanyEvents>;
  return namespace.getByName(companyObjectName(scope, "events"));
}
