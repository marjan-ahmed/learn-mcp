import { DurableObject, env } from "cloudflare:workers";
import { MAX_LINES, MAX_QUANTITY } from "../sales/create-order-schema";
import { tenantObjectName, type TenantContext } from "../tenant";

// One user's short-lived state, kept in a Durable Object: the draft order they
// build over several tool calls, and the times of their recent write calls. Every request for the same name reaches the
// same object, whichever copy of the Worker answers, so the /mcp handler can
// stay stateless (book lesson 17.4).
//
// Everything here is in this.ctx.storage, never in a class field: an idle
// object is removed from memory and comes back with its storage only.
//
// Each method does its reads and writes with no `await` in between, so no other
// call can run halfway through one.

// At most this many write-tool calls in any 60 seconds, per user per company.
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;

// A draft nobody has changed for this long is deleted by the object's alarm.
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export type Draft = {
  // New for every draft. submit_draft stores it on the order, so a retry finds
  // the order already saved (db/neon/0013).
  draftId: string;
  customerId: number | null;
  lines: { productId: number; quantity: number }[];
  // True from the start of a submit until the order is saved or refused. The
  // lines can't change in between, so a retry saves exactly what the first try did.
  submitting: boolean;
};

export type AddResult =
  | { ok: true; draft: Draft }
  | { ok: false; problem: "submitting" | "too_many_lines" }
  | { ok: false; problem: "quantity_too_large"; productId: number };

type DraftRow = { draft_id: string; customer_id: number | null; submitting: number };
type LineRow = { product_id: number; quantity: number };

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // One draft at a time, so its table holds at most one row (id = 1).
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS draft (
        id          INTEGER PRIMARY KEY CHECK (id = 1),
        draft_id    TEXT    NOT NULL,
        customer_id INTEGER,
        submitting  INTEGER NOT NULL DEFAULT 0,
        updated_at  INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS draft_lines (
        product_id INTEGER PRIMARY KEY,
        quantity   INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS write_calls (at INTEGER NOT NULL);
    `);
  }

  // Counts one write call, unless the user has already made WRITE_LIMIT in the
  // last minute. A refused call isn't counted, so waiting retryAfterSeconds is
  // always enough. Counting and recording happen with no `await` between them,
  // so parallel calls can't all slip under the limit.
  takeWriteSlot(now = Date.now()): { ok: true } | { ok: false; retryAfterSeconds: number } {
    this.ctx.storage.sql.exec("DELETE FROM write_calls WHERE at <= ?", now - WRITE_WINDOW_MS);
    const { calls, oldest } = this.ctx.storage.sql
      .exec<{ calls: number; oldest: number | null }>("SELECT count(*) AS calls, min(at) AS oldest FROM write_calls")
      .one();
    if (calls >= WRITE_LIMIT) {
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest! + WRITE_WINDOW_MS - now) / 1000)) };
    }
    this.ctx.storage.sql.exec("INSERT INTO write_calls (at) VALUES (?)", now);
    return { ok: true };
  }

  getDraft(): Draft | null {
    const [row] = this.ctx.storage.sql.exec<DraftRow>("SELECT draft_id, customer_id, submitting FROM draft").toArray();
    if (!row) return null;
    const lines = this.ctx.storage.sql.exec<LineRow>("SELECT product_id, quantity FROM draft_lines ORDER BY product_id").toArray();
    return {
      draftId: row.draft_id,
      customerId: row.customer_id,
      lines: lines.map((l) => ({ productId: l.product_id, quantity: l.quantity })),
      submitting: row.submitting === 1,
    };
  }

  // Adds to the draft, starting one if there is none. A product already on it
  // gets the quantities added together. All of the call is applied, or none.
  async addToDraft(customerId: number | null, items: { productId: number; quantity: number }[]): Promise<AddResult> {
    const before = this.getDraft();
    if (before?.submitting) return { ok: false, problem: "submitting" };

    const quantities = new Map(before?.lines.map((l) => [l.productId, l.quantity]));
    for (const item of items) {
      const quantity = (quantities.get(item.productId) ?? 0) + item.quantity;
      if (quantity > MAX_QUANTITY) return { ok: false, problem: "quantity_too_large", productId: item.productId };
      quantities.set(item.productId, quantity);
    }
    if (quantities.size > MAX_LINES) return { ok: false, problem: "too_many_lines" };

    this.ctx.storage.sql.exec(
      `INSERT INTO draft (id, draft_id, customer_id, updated_at) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         customer_id = coalesce(excluded.customer_id, customer_id),
         updated_at  = excluded.updated_at`,
      before?.draftId ?? crypto.randomUUID(),
      customerId,
      Date.now(),
    );
    for (const [productId, quantity] of quantities) {
      this.ctx.storage.sql.exec(
        "INSERT INTO draft_lines (product_id, quantity) VALUES (?, ?) ON CONFLICT (product_id) DO UPDATE SET quantity = excluded.quantity",
        productId,
        quantity,
      );
    }
    await this.expireLater();
    return { ok: true, draft: this.getDraft()! };
  }

  // Returns how many lines were thrown away.
  async clearDraft(): Promise<number> {
    const lines = this.getDraft()?.lines.length ?? 0;
    this.ctx.storage.sql.exec("DELETE FROM draft_lines; DELETE FROM draft;");
    await this.ctx.storage.deleteAlarm();
    return lines;
  }

  // The draft to save, frozen so it can't change while it is being saved.
  async beginSubmit(): Promise<Draft | null> {
    // A submit counts as a change, so the draft can't expire while it is being saved.
    this.ctx.storage.sql.exec("UPDATE draft SET submitting = 1, updated_at = ?", Date.now());
    const draft = this.getDraft();
    if (draft) await this.expireLater();
    return draft;
  }

  // The order was refused and nothing was saved: let the user fix the draft.
  releaseSubmit(draftId: string): void {
    this.ctx.storage.sql.exec("UPDATE draft SET submitting = 0 WHERE draft_id = ?", draftId);
  }

  // The order is saved. Only that draft is cleared, never one started since.
  async finishSubmit(draftId: string): Promise<void> {
    if (this.getDraft()?.draftId === draftId) await this.clearDraft();
  }

  // An object has one alarm, so setting it again moves it: each change gives
  // the draft another full day. Viewing a draft is not a change.
  private async expireLater(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
  }

  // Cloudflare calls this when the alarm is due, waking the object if it has
  // left memory. It can run more than once, so it decides from what is stored
  // now and never assumes the draft is old.
  async alarm(): Promise<void> {
    const [row] = this.ctx.storage.sql.exec<{ updated_at: number }>("SELECT updated_at FROM draft").toArray();
    if (!row) return;
    const due = row.updated_at + DRAFT_TTL_MS;
    if (Date.now() < due) await this.ctx.storage.setAlarm(due);
    else await this.clearDraft();
  }
}

// The only way the server reaches a UserState object. It takes the tenant
// context (built from the verified token), not a name or an ID, so no tool
// argument can choose whose object is opened.
export function userState(tenant: TenantContext): DurableObjectStub<UserState> {
  // cf types a binding to this Worker's own class without the class's methods,
  // so say which class it is.
  const namespace = env.USER_STATE as DurableObjectNamespace<UserState>;
  return namespace.getByName(tenantObjectName(tenant));
}
