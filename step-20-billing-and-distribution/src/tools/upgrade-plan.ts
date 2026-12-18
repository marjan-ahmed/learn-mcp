import { inputRequired, inputResponse, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createCheckoutLink } from "../billing/checkout";
import { currentPlan } from "../billing/enforce";
import { PAID_PLANS } from "../billing/plans";
import { companyUsage } from "../billing/usage";
import { argsDigest, clientSupportsUrlElicitation, confirmCodec, ConfirmPayloadSchema, type ConfirmPayload } from "../confirm";
import { writeScope } from "../scope";
import { getTenant } from "../tenant";
import { safeDbErrorFields, toolError } from "./errors";
import { requireAdmin } from "./require-admin";
import { writeLimit } from "./write-limit";

const inputSchema = z.strictObject({
  plan: z.enum(PAID_PLANS).describe("The plan to move the company to: pro ($29 a month) or team ($99 a month)."),
});

const outputSchema = z.object({
  plan: z.enum(PAID_PLANS),
  status: z
    .enum(["awaiting_payment", "manage_existing_subscription", "page_opened", "declined", "plan_changed"])
    .describe(
      "awaiting_payment: the link opens a new Stripe Checkout. manage_existing_subscription: the company already pays, and the link opens Stripe's customer portal. " +
        "page_opened: the person agreed to open Stripe's page; the plan has NOT changed yet. declined: the person didn't open it. plan_changed: Stripe has confirmed, and the company is on this plan now.",
    ),
  url: z.string().nullable().describe("The Stripe page for the admin to open in a browser. Null once the page has been offered."),
  expires_at: z.string().nullable().describe("When the Checkout link stops working (ISO 8601), or null for the portal."),
});

// The key of the one URL question in inputRequests / inputResponses.
const PAY_KEY = "pay";

export function registerUpgradePlan(server: McpServer): void {
  server.registerTool(
    "upgrade_plan",
    {
      scopeChallenge: writeScope(),
      title: "Get a link to upgrade the company's plan (admins only)",
      description:
        "Creates a Stripe link where a company admin pays for the Pro or Team plan, or changes or cancels a plan the company already has. Use it only when the user asks to upgrade, change or cancel their plan. Only admins may use it; for anyone else it returns a 403 error, which you should pass on plainly. A client that can open pages shows the person Stripe's page to open; any other gets the link in the text, which you give the user to open themselves. Never ask for card details in the chat. The plan has NOT changed when this tool returns: it changes after the payment, when Stripe confirms it, so never say the upgrade is done: use get_my_plan to see whether it has. Each call makes a new link and closes the earlier ones.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        // It charges nothing itself: the admin pays, or not, on Stripe's page.
        destructiveHint: false,
        idempotentHint: false,
        // It talks to Stripe.
        openWorldHint: true,
      },
    },
    async ({ plan }, ctx) => {
      const limited = await writeLimit("upgrade_plan");
      if (limited) return limited;
      const tenant = getTenant();
      const refused = requireAdmin(tenant, "change the company's plan");
      if (refused) return refused;

      // The retry after Stripe's page was offered (step 20). The SDK has already
      // checked the sealed state's MAC, expiry and bind (company, user, method);
      // here we check it was for THIS tool and THIS plan. No new link is made:
      // that would close the Checkout the person is paying on.
      const state = ctx.mcpReq.requestState<ConfirmPayload>();
      if (state !== undefined) {
        const parsed = ConfirmPayloadSchema.safeParse(state);
        if (!parsed.success || parsed.data.tool !== "upgrade_plan" || parsed.data.args !== (await argsDigest({ plan }))) {
          return toolError("Nothing was changed. That answer was not for this upgrade. Call upgrade_plan again.");
        }
        const answer = inputResponse(ctx.mcpReq.inputResponses, PAY_KEY);
        if (answer.kind === "elicit" && answer.action !== "accept") {
          return {
            content: [{ type: "text", text: "The person didn't open Stripe's page, so nothing was charged and the plan is the same. Call upgrade_plan again if they change their mind." }],
            structuredContent: { plan, status: "declined" as const, url: null, expires_at: null },
          };
        }
        if (answer.kind === "elicit") {
          // They agreed to open it. Whether they paid is Stripe's to say, through the webhook.
          const now = await currentPlan(tenant).catch(() => null);
          if (now?.current?.plan === plan) {
            return {
              content: [{ type: "text", text: `Stripe has confirmed the payment: your company is on the ${now.current.name} plan now.` }],
              structuredContent: { plan, status: "plan_changed" as const, url: null, expires_at: null },
            };
          }
          return {
            content: [
              {
                type: "text",
                text: "Stripe's page was opened, and the plan has NOT changed yet: it changes only when Stripe confirms the payment, usually within a minute of paying. Don't say the upgrade is done. Ask the person to tell you when they've paid, then check with get_my_plan.",
              },
            ],
            structuredContent: { plan, status: "page_opened" as const, url: null, expires_at: null },
          };
        }
        // No answer came back with the state: make the link again, below.
      }

      try {
        const link = await createCheckoutLink(tenant, plan);
        if (link.kind === "contract") {
          return toolError("Your company's plan is set by its contract with Stockroom, so it can't be changed here. Ask your Stockroom contact.");
        }
        // Shared with the limit messages (src/billing/enforce.ts), so they show
        // the link the admin already has instead of making another session.
        if (link.kind === "checkout") await companyUsage(tenant).saveLink(plan, link.url, Date.parse(link.expiresAt)).catch(() => {});
        const paying = link.kind === "portal";

        // A client that can open a page asks the person to, and the page opens
        // on Stripe's own address. It never shows a form for card details.
        if (clientSupportsUrlElicitation(ctx)) {
          const payload: ConfirmPayload = { v: 1, tool: "upgrade_plan", args: await argsDigest({ plan }), n: crypto.randomUUID() };
          return inputRequired({
            inputRequests: {
              [PAY_KEY]: inputRequired.elicitUrl({
                message: paying
                  ? "Open Stripe's page to change or cancel your company's plan. Nothing changes until you do it there."
                  : `Open Stripe's secure page to pay for the ${plan === "pro" ? "Pro" : "Team"} plan. You enter your card there, never in this chat, and the plan changes only after Stripe confirms the payment.`,
                url: link.url,
              }),
            },
            requestState: await confirmCodec().mint(payload, ctx),
          });
        }
        const text = paying
          ? `Your company already has a paid plan. Open this Stripe page to change or cancel it: ${link.url}`
          : `Open this Stripe page to pay for the ${plan === "pro" ? "Pro" : "Team"} plan: ${link.url}\n\nThe link works for one hour. The plan changes once Stripe confirms the payment.`;
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            plan,
            status: paying ? ("manage_existing_subscription" as const) : ("awaiting_payment" as const),
            url: link.url,
            expires_at: link.kind === "checkout" ? link.expiresAt : null,
          },
        };
      } catch (err) {
        console.error(JSON.stringify({ event: "upgrade_plan_error", ...safeDbErrorFields(err) }));
        return toolError(
          "The payment link couldn't be created just now. Nothing was charged and the plan is the same. Try upgrade_plan again in a moment, and if it keeps failing, contact Stockroom.",
        );
      }
    },
  );
}
