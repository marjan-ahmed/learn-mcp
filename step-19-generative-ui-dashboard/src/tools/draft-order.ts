import { readScope, scopeAppTool } from "../scope";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { ORDER_FORM_URI } from "../ui/widgets";
import { writeScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { quote, untrustedResult } from "../untrusted";
import { forTenant } from "../db/tenant";
import { ORDER_SQL, saveOrder, sumLines } from "../sales/create-order";
import { createOrderOutputSchema, EARLIEST_DATE, MAX_LINES, MAX_QUANTITY, todayUtc } from "../sales/create-order-schema";
import { draftOutputSchema, type DraftView } from "../sales/draft-schema";
import { userState, type Draft } from "../state/user-state";
import { publishEvents } from "../events/publish";
import { getTenant, tenantEnvelope, type TenantContext } from "../tenant";
import { confirm, confirmationInputs } from "../confirm";
import { safeDbErrorFields, salesDbUnavailable, toolError } from "./errors";
import { writeLimit } from "./write-limit";

// The draft order, built over several calls: add_to_draft, view_draft,
// clear_draft and submit_draft. The draft lives in the signed-in user's
// UserState object (src/state/user-state.ts); an order exists only after
// submit_draft saves it in Neon. No tool takes a user, company or draft ID.

// The draft's shape lives in sales/draft-schema.ts, shared with the order form widget.

// Adds the customer's and products' names and today's prices to the stored IDs.
async function describeDraft(tenant: TenantContext, draft: Draft | null): Promise<DraftView> {
  if (!draft) return { status: "empty", customer: null, lines: [], total: 0 };
  const found = await forTenant(tenant, async (client) => ({
    customer:
      draft.customerId === null
        ? undefined
        : (await client.query<{ name: string; city: string }>(ORDER_SQL.customer, [tenant.orgId, draft.customerId])).rows[0],
    products: (
      await client.query<{ product_id: number; name: string; price: number }>(ORDER_SQL.catalog, [
        tenant.orgId,
        draft.lines.map((l) => l.productId),
      ])
    ).rows,
  }));
  const catalog = new Map(found.products.map((p) => [p.product_id, p]));
  const lines = draft.lines.map((l) => {
    const product = catalog.get(l.productId);
    const price = product?.price ?? 0;
    return {
      product_id: l.productId,
      product: product?.name ?? "(no longer in the catalog)",
      quantity: l.quantity,
      unit_price: price,
      line_total: Math.round(l.quantity * price * 100) / 100,
    };
  });
  return {
    status: draft.submitting ? "unfinished_submit" : "open",
    customer: found.customer && draft.customerId !== null ? { customer_id: draft.customerId, ...found.customer } : null,
    lines,
    total: sumLines(lines),
  };
}

function draftText(view: DraftView): string {
  if (view.status === "empty") return "There is no draft order (one left unchanged for 24 hours is deleted). Start one with add_to_draft.";
  const who = view.customer ? `for ${quote(view.customer.name)} (${quote(view.customer.city)})` : "with no customer yet (add_to_draft with customer_id)";
  const lines = view.lines.map((l) => `- ${l.quantity} x ${quote(l.product)} at ${l.unit_price.toFixed(2)} = ${l.line_total.toFixed(2)}`).join("\n");
  const note =
    view.status === "unfinished_submit"
      ? "A submit didn't finish: call submit_draft again. It can't create a second order."
      : "Not an order yet: call submit_draft when the user confirms.";
  return `Draft order ${who}, total ${view.total.toFixed(2)}:\n${lines}\n${note}`;
}

// Step 16: customer and product names are stored text, quoted and marked as data (src/untrusted.ts).
function draftResult(view: DraftView) {
  return untrustedResult(draftText(view), view as unknown as Record<string, unknown>, ["customer.name", "customer.city", "lines[].product"]);
}

export function registerDraftOrderTools(server: McpServer): void {
  server.registerTool(
    "add_to_draft",
    {
      scopeChallenge: writeScope(),
      title: "Add to the draft order",
      description:
        "Adds products to the signed-in user's draft order, and sets or changes its customer. Use it while the user is putting an order together over several messages. " +
        "A product already on the draft gets the quantities added together, so don't repeat a call that succeeded. " +
        "Nothing is ordered until submit_draft, and a draft left unchanged for 24 hours is deleted. To record a complete order in one go, use create_order instead. " +
        "If the user gave the ids, don't look them up first: use them as given (an unknown id is refused and nothing is saved, and the result shows the names). If they gave names, look the customer up with find_customers and each product with find_products (in that order); never call list_orders or get_sales_summary to find an id (they open a table or chart on the user's screen), and never invent ids.",
      inputSchema: z.strictObject({
        customer_id: z.number().int().positive().optional().describe("The customer's id. Needed once before submit_draft."),
        items: z
          .array(
            z.strictObject({
              product_id: z.number().int().positive(),
              quantity: z.number().int().min(1).max(MAX_QUANTITY).describe("How many units to add."),
            }),
          )
          .min(1)
          .max(MAX_LINES),
      }),
      outputSchema: draftOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer_id, items }) => {
      const limited = await writeLimit("add_to_draft");
      if (limited) return limited;
      const tenant = getTenant();
      const productIds = items.map((i) => i.product_id);
      try {
        // Checked now, so a wrong id is caught while the user is still adding.
        const missing = await forTenant(tenant, async (client) => {
          if (customer_id !== undefined) {
            const customer = await client.query(ORDER_SQL.customer, [tenant.orgId, customer_id]);
            if (customer.rows.length === 0) return `customer ${customer_id}`;
          }
          const found = await client.query<{ product_id: number }>(ORDER_SQL.products, [tenant.orgId, productIds]);
          const ids = new Set(found.rows.map((r) => r.product_id));
          const unknown = productIds.filter((id) => !ids.has(id));
          return unknown.length > 0 ? `product ${unknown.join(", ")}` : null;
        });
        if (missing) {
          return toolError(`Nothing was added: there is no ${missing} in your company. Look up the right id (find_products for products, list_orders for customers), then call add_to_draft again.`);
        }

        const added = await userState(tenant).addToDraft(
          customer_id ?? null,
          items.map((i) => ({ productId: i.product_id, quantity: i.quantity })),
        );
        if (!added.ok) {
          const why =
            added.problem === "submitting"
              ? "a submit of this draft didn't finish. Call submit_draft to finish it (it can't create a second order), then start a new draft"
              : added.problem === "too_many_lines"
                ? `a draft holds at most ${MAX_LINES} products. Submit this one first`
                : `product ${"productId" in added ? added.productId : ""} would go over ${MAX_QUANTITY} units`;
          return toolError(`Nothing was added: ${why}.`);
        }
        return draftResult(await describeDraft(tenant, added.draft));
      } catch (err) {
        console.error(JSON.stringify({ event: "draft_error", tool: "add_to_draft", ...safeDbErrorFields(err) }));
        return toolError("add_to_draft didn't finish. Check view_draft before adding again, so nothing is added twice.");
      }
    },
  );

  // Step 19: linked to a page (MCP Apps), so it goes through registerAppTool,
  // and its scope check is set after registration (src/scope.ts).
  const viewTool = registerAppTool(
    server,
    "view_draft",
    {
      title: "View the draft order",
      description:
        "Shows the signed-in user's draft order (the AI app can show it in the order form, marked not saved yet): customer, lines and an estimated total at today's prices. Use it after add_to_draft when the user wants to see the draft, and before submit_draft so the user can confirm. For saved orders use list_orders.",
      inputSchema: z.strictObject({}),
      outputSchema: draftOutputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: ORDER_FORM_URI } },
    },
    async () => {
      const tenant = getTenant();
      try {
        return draftResult(await describeDraft(tenant, await userState(tenant).getDraft()));
      } catch (err) {
        return salesDbUnavailable("view_draft", err);
      }
    },
  );
  scopeAppTool(viewTool, readScope());

  server.registerTool(
    "clear_draft",
    {
      scopeChallenge: writeScope(),
      title: "Throw away the draft order",
      description:
        "Deletes the signed-in user's whole draft order. Use it only when the user asks to cancel, clear or start over. It does not change any saved order. " +
        "When there is a draft, the user must confirm by typing CLEAR: the first call changes nothing and asks them (a form, or a confirmation_token to send back with confirm_text).",
      // Step 16: only the two-call confirmation inputs (src/confirm.ts).
      inputSchema: z.strictObject(confirmationInputs),
      outputSchema: z.object({ lines_removed: z.number().int() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation_token, confirm_text }, ctx) => {
      const limited = await writeLimit("clear_draft");
      if (limited) return limited;
      const state = userState(getTenant());
      const draft = await state.getDraft();
      const unfinished = draft?.submitting;
      // Step 16: deleting a draft can't be undone, so ask first. With no draft
      // there is nothing to lose, so no question.
      if (draft && draft.lines.length > 0) {
        const confirmed = await confirm(
          ctx,
          {
            tool: "clear_draft",
            // The draft's own ID, so a confirmation for this draft can't clear
            // a newer one started afterwards.
            args: { draft_id: draft.draftId },
            word: "CLEAR",
            action: `This deletes your whole draft order (${draft.lines.length} product line${draft.lines.length === 1 ? "" : "s"}). Saved orders don't change.`,
          },
          { confirmation_token, confirm_text },
        );
        if (!confirmed.ok) return confirmed.result;
      }
      const removed = await state.clearDraft();
      const text = removed === 0 ? "There was no draft to clear." : `Cleared the draft (${removed} product lines). No saved order changed.` +
          (unfinished ? " A submit of it had not finished, so check list_orders before ordering again: it may already be saved." : "");
      return { content: [{ type: "text", text }], structuredContent: { lines_removed: removed } };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      scopeChallenge: writeScope(),
      title: "Submit the draft order",
      description:
        "Saves the signed-in user's draft as a real sales order, then clears the draft. Call it once the user has seen the draft (view_draft) and confirmed it; if they have already seen it or say to submit it, call this directly instead of showing it again. " +
        "Each line is charged the product's current catalog price. If it fails or you are unsure it worked, call it again: the same draft never becomes two orders.",
      inputSchema: z.strictObject({
        order_date: z.iso.date().optional().describe(`YYYY-MM-DD. Leave out for today (UTC). Not in the future or before ${EARLIEST_DATE}.`),
      }),
      outputSchema: createOrderOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ order_date }) => {
      const limited = await writeLimit("submit_draft");
      if (limited) return limited;
      const today = todayUtc();
      const date = order_date ?? today;
      if (date > today || date < EARLIEST_DATE) {
        return toolError(`Nothing was saved: the order date ${date} must be between ${EARLIEST_DATE} and today (${today} UTC).`);
      }

      const tenant = getTenant();
      const state = userState(tenant);
      const draft = await state.beginSubmit();
      if (!draft) {
        return toolError("There is no draft to submit. If you just submitted one, it is saved: check list_orders. Otherwise start with add_to_draft.");
      }
      if (draft.customerId === null) {
        await state.releaseSubmit(draft.draftId);
        return toolError("Nothing was saved: the draft has no customer. Call add_to_draft with customer_id, then submit_draft.");
      }
      const customerId = draft.customerId;

      let result;
      try {
        result = await forTenant(tenant, (client) =>
          saveOrder(client, tenant.orgId, {
            customerId,
            orderDate: date,
            items: draft.lines,
            draftId: draft.draftId,
            // Step 15: same events as create_order. A second submit of the same
            // draft returns the first order and records nothing new.
            events: { envelope: tenantEnvelope(tenant), orderCreated: true },
          }),
        );
      } catch (err) {
        // The connection can drop after the database committed, so don't claim
        // nothing was saved. The draft stays, and a retry is safe.
        console.error(JSON.stringify({ event: "sales_db_error", tool: "submit_draft", ...safeDbErrorFields(err) }));
        return toolError("The sales database didn't answer, so the order may or may not be saved. The draft is kept: call submit_draft again. It can't create a second order.");
      }
      if (!result.ok) {
        await state.releaseSubmit(draft.draftId);
        const missing = result.problem === "customer_not_found" ? `customer ${customerId}` : `product ${result.productIds.join(", ")}`;
        return toolError(`Nothing was saved: there is no ${missing} in your company any more. Fix the draft (clear_draft, then add_to_draft) and submit again.`);
      }

      // Committed: announce the new outbox rows (none if alreadySaved).
      await publishEvents(tenantEnvelope(tenant), result.eventIds);

      // Only now is the draft cleared. If this fails the order is still saved,
      // and the next submit_draft finds it and clears the draft.
      try {
        await state.finishSubmit(draft.draftId);
      } catch (err) {
        console.error(JSON.stringify({ event: "draft_error", tool: "submit_draft", ...safeDbErrorFields(err) }));
      }

      const o = result.order;
      const verb = result.alreadySaved ? "This draft was already saved as" : "Saved";
      const lines = o.lines.map((l) => `- ${l.quantity} x ${quote(l.product)} at ${l.unit_price.toFixed(2)} = ${l.line_total.toFixed(2)}`).join("\n");
      const text = `${verb} order ${o.order_id} for ${quote(o.customer)} (${quote(o.city)}) on ${o.order_date}, total ${o.total.toFixed(2)}:\n${lines}`;
      return untrustedResult(text, o, ["customer", "city", "lines[].product"]);
    },
  );
}
