import { writeAudit } from "../audit";
import { forTenant, type Self } from "../db/tenant";
import { safeDbErrorFields } from "../tools/errors";
import { inquire, type Inquiry, type PaymentEvent } from "./safepay";

// The ONLY code that turns a payment into a plan. The webhook, the payment page
// and get_my_plan all come here, and none of them is believed: each time, Slate
// asks Safepay what happened, and compares the amount with our own checkout.

export type Outcome = "applied" | "refunded" | "unpaid" | "duplicate" | "already_settled" | "wrong_amount";

type Row = { status: "open" | "paid" | "refunded"; plan: string; seats: number; amount_paisa: number };

export async function settle(who: Self, tracker: string, event?: PaymentEvent): Promise<{ outcome: Outcome; inquiry: Inquiry }> {
  const started = Date.now();
  // Asked before the transaction, so no database connection waits on Safepay.
  const inquiry = await inquire(tracker);
  // The event can overtake Safepay's own records. Fail, so it is sent again.
  if (event?.type === "payment.succeeded" && inquiry.state === "open") throw new Error("Safepay sent payment.succeeded but doesn't show it as paid yet");

  const outcome = await forTenant(who, async (c): Promise<Outcome> => {
    // Locks this payment, so two deliveries at once can't both add a month.
    const row = (
      await c.query<Row>(
        "SELECT p.status, k.plan, k.seats, k.amount_paisa FROM payments p JOIN checkouts k USING (checkout_id) WHERE p.tracker = $1 AND p.org_id = $2 FOR UPDATE OF p",
        [tracker, who.orgId],
      )
    ).rows[0];
    if (!row) throw new Error("No such payment for this org");
    if (event && (await c.query("SELECT 1 FROM payment_events WHERE event_id = $1", [event.id])).rowCount) return "duplicate";

    const set = (status: Row["status"]) => c.query("UPDATE payments SET status = $2, settled_at = now() WHERE tracker = $1", [tracker, status]);
    let result: Outcome;
    if (inquiry.state === "open") result = "unpaid";
    else if (inquiry.state === "returned") {
      result = row.status === "refunded" ? "already_settled" : "refunded";
      if (row.status === "paid") await c.query("SELECT undo_payment($1)", [tracker]);
      if (result === "refunded") await set("refunded");
    } else if (row.status !== "open") {
      // Paid before, or refunded: an old "paid" can't bring a refund back.
      result = "already_settled";
    } else if (inquiry.amountPaisa !== row.amount_paisa) {
      result = "wrong_amount";
    } else {
      if (row.plan === "tutor_seats") await c.query("SELECT add_seats($1, $2, $3, $4)", [who.orgId, who.userId, tracker, row.seats]);
      else await c.query("SELECT add_pass($1, $2, 'safepay', $3)", [who.orgId, row.plan, tracker]);
      await set("paid");
      result = "applied";
    }
    if (event) {
      await c.query("INSERT INTO payment_events (event_id, org_id, user_id, tracker, type, outcome) VALUES ($1, $2, $3, $4, $5, $6)", [event.id, who.orgId, who.userId, tracker, event.type, result]);
    }
    return result;
  });

  // Someone has to look at this one, so it is an error and not a warning.
  if (outcome === "wrong_amount") console.error(JSON.stringify({ event: "payment_wrong_amount", tracker }));
  if (outcome === "applied" || outcome === "refunded" || outcome === "wrong_amount") {
    await writeAudit({ ...who, tool: "safepay_payment", outcome: outcome === "wrong_amount" ? "refused" : "ok", code: outcome, argKeys: [], requestId: event?.id ?? tracker, durationMs: Date.now() - started });
  }
  return { outcome, inquiry };
}

// Settles payments that are still open, for when the webhook never came. A
// failure here is only logged: the webhook will be sent again.
export async function settleOpen(who: Self, checkoutId?: string): Promise<{ paid: boolean; attemptFailed: boolean }> {
  const open = await forTenant(who, async (c) =>
    (
      await c.query<{ tracker: string }>(
        `SELECT tracker FROM payments WHERE org_id = $1 AND status = 'open' AND ($2::uuid IS NULL OR checkout_id = $2) AND created_at > now() - interval '1 day'
          ORDER BY created_at DESC LIMIT 3`,
        [who.orgId, checkoutId ?? null],
      )
    ).rows.map((r) => r.tracker),
  );
  const results = await Promise.allSettled(open.map((t) => settle(who, t)));
  for (const r of results) if (r.status === "rejected") console.error(JSON.stringify({ event: "settle_error", ...safeDbErrorFields(r.reason) }));
  const done = results.map((r) => (r.status === "fulfilled" ? r.value : null));
  // The newest try is the one the person is looking at.
  return { paid: done.some((d) => d?.outcome === "applied"), attemptFailed: done[0]?.inquiry.attemptFailed ?? false };
}
