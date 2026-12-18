import type { Client } from "pg";
import { currentRole } from "../auth/caller";
import { planStillIncludes } from "../billing/runtime";
import { forTenant } from "../db/tenant";
import { publishEvents } from "../events/publish";
import { saveOrder } from "../sales/create-order";
import { resolveTenantConfig } from "../tenant/config";
import { safeDbErrorFields } from "../tools/errors";
import { ImportBatchSchema } from "./message";
import { failed, imported, validateOrder, type RowResult } from "./rows";

// The Worker's queue consumer: Cloudflare calls handleImportQueue with batches
// from the order-imports queue, and with batches from its dead-letter queue.
//
// ONE message = ONE database transaction. Its orders and its row results
// commit together, so a message either happened completely or not at all, and
// a crash before the commit leaves nothing behind for the retry to trip over.
// On top of that, a retry can't duplicate anything:
//   - an order is looked up by (import, order_ref) before it is created
//     (saveOrder's importKey), and that pair is unique in orders (0015);
//   - a row's result is keyed (import, row_no), and a second insert changes
//     nothing (ON CONFLICT DO NOTHING).
//
// WHICH ERRORS RETRY
//   Retry (the work is fine, the world was not): anything thrown while using
//   the database or D1, such as a dropped Hyperdrive connection, a Neon
//   compute that was asleep, a timeout, a deadlock. We call msg.retry() for
//   that one message with a growing delay. After maxRetries it moves to the
//   dead-letter queue, where recordGaveUp marks its rows failed.
//   Do NOT retry (the same message would fail the same way): a message that
//   isn't ours (bad shape), an import that doesn't exist for this company or
//   was started by someone else, an import that is already finished, refused
//   or failed, a user who lost the right to import, and every bad ROW (bad
//   value, unknown customer or product). These are recorded or logged and the
//   message is acked.

export async function handleImportQueue(batch: MessageBatch<unknown>): Promise<void> {
  const deadLetters = batch.queue.endsWith("-dlq");
  // One message at a time: a failure retries only that message, and the
  // earlier ones, already acked, are not repeated.
  for (const msg of batch.messages) {
    try {
      const outcome = deadLetters ? await recordGaveUp(msg.body) : await processImportMessage(msg.body);
      console.log(JSON.stringify({ event: "import_message", queue: batch.queue, outcome, attempts: msg.attempts }));
      msg.ack();
    } catch (err) {
      console.error(JSON.stringify({ event: "import_message_retry", queue: batch.queue, attempts: msg.attempts, ...safeDbErrorFields(err) }));
      msg.retry({ delaySeconds: Math.min(30 * 2 ** (msg.attempts - 1), 300) });
    }
  }
}

type Outcome = "imported" | "bad_message" | "unknown_import" | "wrong_user" | "not_active" | "refused";

async function processImportMessage(raw: unknown): Promise<Outcome> {
  const parsed = ImportBatchSchema.safeParse(raw);
  if (!parsed.success) return "bad_message";
  const { envelope, importId, orders } = parsed.data;
  const { orgId, userId } = envelope;

  // The company's database comes from the tenants table, never from the message.
  const config = await resolveTenantConfig(orgId);

  // Step 15: the outbox rows this message's orders recorded, published only
  // after the transaction below has committed.
  const eventIds: string[] = [];

  // Step 20: asked right before the transaction, so a cancellation that has
  // reached Neon stops the work here (src/billing/runtime.ts).
  const planIncluded = await planStillIncludes(orgId, config.tier, "importRows");

  const outcome = await forTenant({ orgId, databaseBinding: config.databaseBinding }, async (client): Promise<Outcome> => {
    // RLS only shows this company's imports, so another company's import ID is
    // simply "not found". FOR UPDATE makes this import's messages take turns,
    // which the "is the import complete?" check at the end relies on.
    const found = await client.query<{ started_by: string; status: string }>(
      "SELECT started_by, status FROM imports WHERE org_id = $1 AND import_id = $2 FOR UPDATE",
      [orgId, importId],
    );
    const imp = found.rows[0];
    if (!imp) return "unknown_import";
    if (imp.started_by !== userId) return "wrong_user";
    if (imp.status !== "queued" && imp.status !== "running") return "not_active";

    // Authority at run time: the user may have been removed or demoted since
    // they started the import, so ask D1 NOW, right before writing. The rule is
    // the same as the tool's: company admins only.
    const role = await currentRole(userId, orgId);
    // Step 20: and the same for the plan. The company may have cancelled since
    // the import was queued, and imports are not part of the Free plan.
    if (role === "admin" && !planIncluded) {
      await client.query("UPDATE imports SET status = 'refused', refused_reason = $3, finished_at = now() WHERE org_id = $1 AND import_id = $2", [
        orgId,
        importId,
        "The company's plan no longer includes imports (its subscription ended), so this import was stopped before more orders were written. Upgrade the plan and import the rest again.",
      ]);
      return "refused";
    }
    if (role !== "admin") {
      await client.query("UPDATE imports SET status = 'refused', refused_reason = $3, finished_at = now() WHERE org_id = $1 AND import_id = $2", [
        orgId,
        importId,
        role === null
          ? "The user who started this import is no longer a member of the company, so it was stopped before more orders were written."
          : "The user who started this import is no longer a company admin, so it was stopped before more orders were written.",
      ]);
      return "refused";
    }
    if (imp.status === "queued") await client.query("UPDATE imports SET status = 'running' WHERE org_id = $1 AND import_id = $2", [orgId, importId]);

    const results: RowResult[] = [];
    for (const order of orders) {
      const valid = validateOrder(order);
      if (!valid.ok) {
        results.push(...valid.results);
        continue;
      }
      const saved = await saveOrder(client, orgId, {
        customerId: valid.customerId,
        orderDate: valid.orderDate,
        items: valid.items.map(({ productId, quantity }) => ({ productId, quantity })),
        importKey: { importId, ref: order.ref },
        // Imports never send order.created (500 rows would be 500 events),
        // but their orders still count toward sales.threshold_reached.
        events: { envelope, orderCreated: false },
      });
      if (saved.ok) {
        eventIds.push(...saved.eventIds);
        for (const row of order.rows) results.push(imported(row.rowNo, saved.order.order_id));
      } else if (saved.problem === "customer_not_found") {
        const why = `Customer ${valid.customerId} isn't a customer of this company.`;
        for (const row of order.rows) results.push(failed(row.rowNo, why));
      } else {
        const missing = new Set(saved.productIds);
        const byRow = new Map(valid.items.map((i) => [i.rowNo, i.productId]));
        for (const row of order.rows) {
          const product = byRow.get(row.rowNo);
          results.push(
            failed(
              row.rowNo,
              product !== undefined && missing.has(product)
                ? `Product ${product} isn't in this company's catalog.`
                : `Not imported: order ${order.ref} has a product that isn't in this company's catalog, and an order is imported whole or not at all.`,
            ),
          );
        }
      }
    }

    await recordRows(client, orgId, importId, results);
    await finishIfComplete(client, orgId, importId);
    return "imported";
  });

  await publishEvents(envelope, eventIds);
  return outcome;
}

// The dead-letter queue's consumer. A message arrives here after the main
// consumer gave up on it (its retries ran out), so none of its rows has a
// result. Mark them all failed, so the import still finishes and the user is
// told which rows to import again. ON CONFLICT DO NOTHING keeps any result
// already recorded, so nothing that worked is overwritten.
async function recordGaveUp(raw: unknown): Promise<Outcome> {
  const parsed = ImportBatchSchema.safeParse(raw);
  if (!parsed.success) return "bad_message";
  const { envelope, importId, orders } = parsed.data;
  const { orgId, userId } = envelope;
  const config = await resolveTenantConfig(orgId);

  return forTenant({ orgId, databaseBinding: config.databaseBinding }, async (client) => {
    const found = await client.query<{ started_by: string; status: string }>(
      "SELECT started_by, status FROM imports WHERE org_id = $1 AND import_id = $2 FOR UPDATE",
      [orgId, importId],
    );
    const imp = found.rows[0];
    if (!imp) return "unknown_import";
    if (imp.started_by !== userId) return "wrong_user";
    if (imp.status !== "queued" && imp.status !== "running") return "not_active";

    const why = "This batch could not be processed after several attempts (the database was not answering). Import these rows again.";
    await recordRows(client, orgId, importId, orders.flatMap((o) => o.rows.map((r) => failed(r.rowNo, why))));
    await finishIfComplete(client, orgId, importId);
    return "imported";
  });
}

async function recordRows(client: Client, orgId: string, importId: string, results: RowResult[]): Promise<void> {
  if (results.length === 0) return;
  await client.query(
    `INSERT INTO import_rows (org_id, import_id, row_no, ok, order_id, reason)
     SELECT $1, $2, x.row_no, x.ok, x.order_id, x.reason
     FROM unnest($3::int[], $4::bool[], $5::int[], $6::text[]) AS x(row_no, ok, order_id, reason)
     ON CONFLICT (org_id, import_id, row_no) DO NOTHING`,
    [orgId, importId, results.map((r) => r.rowNo), results.map((r) => r.ok), results.map((r) => r.orderId), results.map((r) => r.reason)],
  );
}

// An import is finished when every row has a result. Counted, never kept as a
// number that could be bumped twice. The import row is locked (FOR UPDATE
// above), so two messages finishing together can't both miss the last row.
async function finishIfComplete(client: Client, orgId: string, importId: string): Promise<void> {
  await client.query(
    `UPDATE imports SET status = 'finished', finished_at = now()
     WHERE org_id = $1 AND import_id = $2 AND status IN ('queued', 'running')
       AND (SELECT count(*) FROM import_rows WHERE org_id = $1 AND import_id = $2) >= total_rows`,
    [orgId, importId],
  );
}
