import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { count, currentPlan, dateOf, LABEL, money, planLine } from "../billing/enforce";
import { companyUsage, type UsageKind } from "../billing/usage";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { PLAN_USAGE_URI } from "../ui/widgets";
import { safeDbErrorFields, toolError } from "./errors";

// The company's plan and what it has used this month. Any member may look: the
// numbers are the company's, and a member who hits a limit should be able to
// see why. It changes nothing and is not counted against the plan, so it keeps
// working at the limit (src/billing/enforce.ts, EXEMPT_TOOLS).
//
// The widget (widgets/plan-usage) draws these numbers and nothing else. It has
// no button that pays: money moves only on Stripe's own page, which upgrade_plan
// opens for an admin.

const inputSchema = z.strictObject({});

const planSchema = z.object({ plan: z.enum(["free", "pro", "team"]), name: z.string(), price_per_month: z.number(), summary: z.string() });

const outputSchema = z.object({
  plan: z.enum(["free", "pro", "team", "contract"]).describe("The company's plan. contract: an enterprise company, whose plan is its contract with Stockroom and is not counted here."),
  plan_name: z.string(),
  price_per_month: z.number().nullable().describe("US dollars a month, or null for a contract."),
  subscription_status: z.string().nullable().describe("Stripe's word for the subscription (active, past_due...), or null if the company has never paid."),
  metered: z.boolean().describe("False for a contract: there is no allowance to use up."),
  resets_at: z.string().describe("When this month's count starts again (ISO 8601, UTC)."),
  allowances: z.array(
    z.object({
      kind: z.enum(["calls", "reports", "importRows"]),
      label: z.string(),
      used: z.number().int(),
      limit: z.number().int(),
    }),
  ),
  next_plan: planSchema.nullable().describe("The plan above this one, or null on the top plan and on a contract."),
  can_upgrade: z.boolean().describe("True if the signed-in user is a company admin and there is a higher plan. Only admins can upgrade."),
});

export function registerGetMyPlan(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "get_my_plan",
    {
      title: "Show my company's plan and this month's usage",
      description:
        "Shows which plan the signed-in user's company is on and how much of this month's allowance it has used: tool calls, yearly sales reports and imported order rows, with the date the count starts again. " +
        "Use it when the user asks about their plan, their limits or how much they have used, and after an upgrade to see whether the plan has changed. It changes nothing, costs nothing, and still works when the company is at its limit. " +
        "To upgrade, use upgrade_plan (admins only). The plan changes only when Stripe confirms a payment, so after an upgrade this tool is the way to find out whether it has happened.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: PLAN_USAGE_URI } },
    },
    async () => {
      const tenant = getTenant();
      let view;
      let used;
      let resetsAt;
      try {
        view = await currentPlan(tenant);
        const peek = await companyUsage(tenant).peek();
        used = peek.usage;
        resetsAt = peek.resetsAt;
      } catch (err) {
        console.error(JSON.stringify({ event: "get_my_plan_error", ...safeDbErrorFields(err) }));
        return toolError("Your company's plan couldn't be read just now. Nothing was changed. Try get_my_plan again in a moment.");
      }

      const kinds: UsageKind[] = ["calls", "reports", "importRows"];
      const current = view.current;
      const next = view.next;
      const structured = {
        plan: current?.plan ?? ("contract" as const),
        plan_name: current?.name ?? "Enterprise (contract)",
        price_per_month: current ? current.priceCents / 100 : null,
        subscription_status: view.status,
        metered: current !== null,
        resets_at: resetsAt,
        allowances: current ? kinds.map((kind) => ({ kind, label: LABEL[kind], used: used[kind], limit: current.limits[kind] })) : [],
        next_plan: next ? { plan: next.plan as "free" | "pro" | "team", name: next.name, price_per_month: next.priceCents / 100, summary: planLine(next) } : null,
        can_upgrade: tenant.role === "admin" && next !== null,
      };

      const text = current
        ? `Your company is on the ${current.name} plan (${money(current.priceCents)} a month). This month it has used ${kinds
            .map((k) => `${count(used[k])} of ${count(current.limits[k])} ${LABEL[k]}`)
            .join(", ")}. The count starts again on ${dateOf(resetsAt)}. ` +
          (next
            ? tenant.role === "admin"
              ? `To get more, an admin can upgrade to ${planLine(next)}: say so and call upgrade_plan; payment is on a Stripe page outside the chat.`
              : `To get more, ask a company admin to upgrade to ${planLine(next)}.`
            : "This is the highest plan.") +
          (view.status && view.status !== "active" ? ` The subscription's status at Stripe is ${view.status}.` : "")
        : "Your company's plan is its contract with Stockroom, so this server doesn't count its use. Ask your Stockroom contact about its terms.";
      return {
        content: [
          {
            type: "text",
            text: `${text}\n\nWhere the AI app shows this plan, the user already sees the figures above: reply with one or two sentences, and don't draw them again.`,
          },
        ],
        structuredContent: structured,
      };
    },
  );
  scopeAppTool(tool, readScope());
}
