import { inputRequired, inputResponse, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { emailOf } from "../auth/email";
import { createCheckout, readCheckout } from "../billing/checkout";
import { usedToday } from "../billing/enforce";
import { PASS_TERMS } from "../billing/offer";
import { currentPlan, dateOf, planLine, planRow, rupees } from "../billing/plans";
import { mayPay, paymentsReady, TEST_MODE } from "../billing/safepay";
import { settleOpen } from "../billing/settle";
import { argsDigest, clientSupportsUrlElicitation, confirmCodec, ConfirmPayloadSchema, type ConfirmPayload } from "../confirm";
import { forTenant } from "../db/tenant";
import { readScope, writeScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable, toolError } from "./errors";
import { rateLimit } from "./rate-limit";

// The three tools about plans. None of them can grant one: only a payment that
// Safepay confirms (src/billing/settle.ts), a seat somebody paid for, or the
// owner's script (scripts/add-pass.ts) can.

const PLAN = z.enum(["free", "monthly", "tutor_seats"]);
const PAY_KEY = "pay";

const planOutput = z.object({
  plan: PLAN,
  name: z.string(),
  all_chapters: z.boolean().describe("False on Free, which includes only the first chapter of each subject."),
  paid_until: z.string().nullable().describe("When the paid time ends (ISO 8601), or null on Free."),
  calls_today: z.object({ used: z.number(), limit: z.number(), resets_at: z.string() }),
  seats: z
    .array(z.object({ code: z.string(), status: z.enum(["free", "used", "ended"]), use_before: z.string() }))
    .describe("Tutor seats this person bought, newest first. It never says which student used one."),
  account_code: z.string().describe("Identifies the account to Slate's support for a manual payment. It gives no access."),
});

const upgradeInput = z.strictObject({
  plan: z.enum(["monthly", "tutor_seats"]).describe("monthly: 30 days for the person asking. tutor_seats: codes that give students 30 days each."),
  seats: z.number().int().min(1).max(50).default(1).describe("How many tutor seats, from 1 to 50. Ignored for monthly."),
});
const upgradeOutput = z.object({
  status: z.enum(["awaiting_payment", "page_opened", "declined", "paid"]).describe("Only paid means Safepay has confirmed the payment. In every other status the plan has not changed."),
  plan: z.enum(["monthly", "tutor_seats"]),
  seats: z.number(),
  amount_rupees: z.number(),
  url: z.string().nullable().describe("The payment page, or null once it has been offered."),
  expires_at: z.string().nullable(),
});

export function registerPlanTools(server: McpServer): void {
  server.registerTool(
    "get_my_plan",
    {
      scopeChallenge: readScope(),
      title: "My Slate plan and calls left",
      description:
        "Shows which Slate plan the signed-in person is on (Free, Monthly or a tutor seat), how many of the day's calls they have used, when paid time ends, and any tutor seat codes they bought. " +
        "It also checks unfinished payments with Safepay, so a payment that just went through is added. It doesn't count as a call.",
      inputSchema: z.strictObject({}),
      outputSchema: planOutput,
      // It can record a payment, so it isn't read-only, and it talks to Safepay.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      const tenant = getTenant();
      try {
        if (paymentsReady()) await settleOpen(tenant);
        const { plan, used, seats, monthly } = await forTenant(tenant, async (c) => ({
          plan: await currentPlan(c, tenant.orgId),
          used: await usedToday(c, tenant),
          monthly: await planRow(c, "monthly"),
          seats: (
            await c.query<{ code: string; status: "free" | "used" | "ended"; use_before: Date }>(
              `SELECT code, CASE WHEN revoked_at IS NOT NULL OR (redeemed_at IS NULL AND expires_at <= now()) THEN 'ended' WHEN redeemed_at IS NOT NULL THEN 'used' ELSE 'free' END AS status,
                      expires_at AS use_before
                 FROM seats WHERE org_id = $1 ORDER BY created_at DESC, code LIMIT 100`,
              [tenant.orgId],
            )
          ).rows.map((s) => ({ ...s, use_before: new Date(s.use_before).toISOString() })),
        }));
        const out = {
          plan: plan.plan,
          name: plan.name,
          all_chapters: plan.all_chapters,
          paid_until: plan.paid_until,
          calls_today: { used: used.used, limit: plan.calls_per_day, resets_at: used.resetsAt },
          seats,
          account_code: tenant.userId,
        };
        const text = [
          `${plan.name} plan${plan.paid_until ? `, paid until ${dateOf(plan.paid_until)}` : ", which includes the first chapter of each subject"}. ${used.used} of ${plan.calls_per_day} calls used today.`,
          ...(plan.plan === "free" ? [`The paid plan, only if they asked about it: ${planLine(monthly)}. ${PASS_TERMS}.`] : []),
          ...(seats.length ? [`Seat codes: ${seats.map((s) => `${s.code} (${s.status})`).join(", ")}.`] : []),
        ].join("\n");
        return { content: [{ type: "text", text }], structuredContent: out };
      } catch (err) {
        return databaseUnavailable("get_my_plan", err);
      }
    },
  );

  server.registerTool(
    "upgrade_plan",
    {
      scopeChallenge: writeScope(),
      title: "Upgrade to a paid Slate plan",
      description:
        "Upgrades Slate itself, to Monthly (30 days) or tutor seats. This is Slate's own plan, not a ChatGPT or Claude subscription. " +
        "Creates a link to a page outside the chat where the student, a parent or a tutor pays for Slate by card or Raast (JazzCash, Easypaisa or a bank app). " +
        "It never takes card or account details. The plan has not changed when this returns: it changes when Safepay confirms the payment.",
      inputSchema: upgradeInput,
      outputSchema: upgradeOutput,
      // It charges nothing itself: the person pays, or not, on the page.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan, seats: asked }, ctx) => {
      const tenant = getTenant();
      const seats = plan === "monthly" ? 1 : asked;
      const args = await argsDigest({ plan, seats });
      try {
        // The answer to "open this page?". The SDK has checked the seal, the time
        // and the person; this checks it was for this tool and this purchase.
        // Its nonce is the checkout, so no new link is made.
        const state = ctx.mcpReq.requestState<ConfirmPayload>();
        if (state !== undefined) {
          const payload = ConfirmPayloadSchema.safeParse(state);
          if (!payload.success || payload.data.tool !== "upgrade_plan" || payload.data.args !== args) {
            return toolError("Nothing was changed. That answer was not for this purchase. Call upgrade_plan again.");
          }
          const answer = inputResponse(ctx.mcpReq.inputResponses, PAY_KEY);
          if (answer.kind === "elicit") {
            const reply = (status: "declined" | "paid" | "page_opened", text: string, paisa: number) => ({
              content: [{ type: "text" as const, text }],
              structuredContent: { status, plan, seats, amount_rupees: paisa / 100, url: null, expires_at: null },
            });
            if (answer.action === "accept") await settleOpen(tenant, payload.data.n);
            const checkout = await readCheckout(tenant, payload.data.n);
            if (!checkout) return toolError("Nothing was changed. That payment link is gone. Call upgrade_plan again.");
            if (checkout.paid) return reply("paid", `Safepay has confirmed the payment. ${plan === "monthly" ? "The plan is active now." : "get_my_plan shows the seat codes."}`, checkout.amountPaisa);
            if (answer.action !== "accept") return reply("declined", "The payment page wasn't opened, so nothing was charged and the plan is the same.", checkout.amountPaisa);
            return reply(
              "page_opened",
              "The payment page was opened, and the plan has NOT changed yet: it changes only when Safepay confirms the payment. Don't say the upgrade is done. When the student says they have paid, check with get_my_plan.",
              checkout.amountPaisa,
            );
          }
        }

        if (!paymentsReady() || !mayPay(await emailOf(tenant.userId))) {
          return toolError("Paying inside Slate isn't open to this account yet. Nothing was charged and the plan is the same. The student can write to Slate's support, at the address on its website, to pay another way.");
        }
        const checkout = await createCheckout(tenant, plan, seats);
        const price = rupees(checkout.amountPaisa);
        const buying = plan === "monthly" ? "30 days of Slate" : `${seats} tutor seat${seats === 1 ? "" : "s"} for 30 days each`;

        if (clientSupportsUrlElicitation(ctx)) {
          const payload: ConfirmPayload = { v: 1, tool: "upgrade_plan", args, n: checkout.id };
          return inputRequired({
            inputRequests: {
              [PAY_KEY]: inputRequired.elicitUrl({ message: `Open Slate's payment page to pay ${price} for ${buying}. You pay there, never in this chat. ${PASS_TERMS.replace('unless they pay', 'unless you pay')}.`, url: checkout.url }),
            },
            requestState: await confirmCodec().mint(payload, ctx),
          });
        }
        return {
          content: [
            {
              type: "text",
              text:
                `${price} for ${buying}. Give the student this link to pay by card, JazzCash, Easypaisa or a bank app: ${checkout.url}\n` +
                `${TEST_MODE ? "This is Safepay's test mode, so no real money moves. " : ""}${PASS_TERMS}. Tell the student that before they open the link. The link lasts one hour. The plan has NOT changed yet: when they say they have paid, check with get_my_plan.`,
            },
          ],
          structuredContent: { status: "awaiting_payment" as const, plan, seats, amount_rupees: checkout.amountPaisa / 100, url: checkout.url, expires_at: checkout.expiresAt },
        };
      } catch (err) {
        return databaseUnavailable("upgrade_plan", err);
      }
    },
  );

  server.registerTool(
    "redeem_seat_code",
    {
      scopeChallenge: writeScope(),
      title: "Use a tutor's seat code",
      description:
        "Uses a seat code that a tutor bought and gives the signed-in student 30 days of the paid plan, after any paid time they already have. " +
        "Each code works once. The tutor doesn't see who used it, or any marks.",
      inputSchema: z.strictObject({
        code: z
          .string()
          .max(40)
          .transform((s) => s.replace(/[\s-]/g, "").toUpperCase())
          .pipe(z.string().regex(/^[0-9A-F]{12}$/, "A seat code has 12 characters, 0 to 9 and A to F."))
          .describe("The 12-character code from the tutor."),
      }),
      outputSchema: z.object({ paid_until: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ code }) => {
      // Few tries, so codes can't be guessed.
      const limited = await rateLimit("confirm", "redeem_seat_code");
      if (limited) return limited;
      try {
        const until = await forTenant(getTenant(), async (c) => (await c.query<{ until: Date | null }>("SELECT redeem_seat($1) AS until", [code])).rows[0]!.until);
        if (!until) return toolError("Nothing was changed. That code isn't valid: it may be mistyped, already used or too old. Ask the tutor to check it.");
        const paid_until = new Date(until).toISOString();
        return { content: [{ type: "text", text: `The code worked. The paid plan runs until ${dateOf(paid_until)}.` }], structuredContent: { paid_until } };
      } catch (err) {
        return databaseUnavailable("redeem_seat_code", err);
      }
    },
  );
}
