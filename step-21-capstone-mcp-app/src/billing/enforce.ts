import { forTenant } from "../db/tenant";
import { safeDbErrorFields, toolError, type ToolError } from "../tools/errors";
import type { TenantContext } from "../tenant";
import { getTenant } from "../tenant";
import { createCheckoutLink } from "./checkout";
import { keepsPlan, readCompanyPlan, type PlanName } from "./plans";
import { companyUsage, nextResetAt, type Usage, type UsageKind } from "./usage";

// The plan check (book lesson 17.9, and "Where does the check of who has paid
// go?" in 20.15): at the start of every tool call the server reads the
// company's plan from Neon, counts the call in the company's usage object, and
// refuses with a message the model can act on when the month's allowance is
// used up. The check is on the server, so it holds whatever client, widget or
// model made the call.
//
// WHAT COUNTS
//   calls        every tool call that runs, except the two that must keep
//                working at the limit (EXEMPT_TOOLS). A refused call isn't counted.
//   reports      one for each yearly report that is really started.
//   importRows   one for each CSV row of an import that is really queued.
//
// WHO IS NOT METERED. An enterprise company's plan is its contract with
// Stockroom, not a subscription (src/billing/checkout.ts), so it has no
// allowance to count here.

// get_my_plan shows the month's use, and upgrade_plan is the way out of a
// limit. Counting or refusing either would lock a company out of fixing it.
export const EXEMPT_TOOLS = new Set(["get_my_plan", "upgrade_plan"]);

// Tools that need a report, checked at the start of the call and charged only
// when a run is really created (an already-running report costs nothing).
export const NEEDS: Record<string, Partial<Usage>> = {
  start_sales_report: { reports: 1 },
  generate_sales_report: { reports: 1 },
};

// From this share of the month's allowance, an action asks first
// (src/billing/spend-confirm.ts).
export const LARGE_SHARE = 0.05;

export const LABEL: Record<UsageKind, string> = { calls: "tool calls", reports: "yearly sales reports", importRows: "imported order rows" };

export type PlanRow = { plan: PlanName; name: string; priceCents: number; limits: Usage };

export type PlanView = {
  // null for an enterprise company: its plan is a contract, with no allowance here.
  current: PlanRow | null;
  // Stripe's word for the subscription (active, past_due...), or null on Free.
  status: string | null;
  // The plan above this one, or null on the top plan and on a contract.
  next: PlanRow | null;
};

const ORDER: PlanName[] = ["free", "pro", "team"];

type PlanQuery = { plan: PlanName; name: string; price_cents: number; monthly_calls: number; monthly_reports: number; monthly_import_rows: number };

const toRow = (r: PlanQuery): PlanRow => ({
  plan: r.plan,
  name: r.name,
  priceCents: r.price_cents,
  limits: { calls: r.monthly_calls, reports: r.monthly_reports, importRows: r.monthly_import_rows },
});

// The company's plan right now: what Stripe's webhook last wrote to Neon, or
// Free if it never did. A subscription that has ended counts as Free.
export async function currentPlan(tenant: Pick<TenantContext, "orgId" | "tier">): Promise<PlanView> {
  if (tenant.tier === "enterprise") return { current: null, status: null, next: null };
  return forTenant({ orgId: tenant.orgId }, async (client) => {
    const company = await readCompanyPlan(client, tenant.orgId);
    const { rows } = await client.query<PlanQuery>("SELECT plan, name, price_cents, monthly_calls, monthly_reports, monthly_import_rows FROM plans");
    const byName = new Map(rows.map((r) => [r.plan, toRow(r)]));
    const effective: PlanName = company && keepsPlan(company.status) ? company.plan : "free";
    const current = byName.get(effective);
    if (!current) throw new Error(`The plans table has no row for ${effective}.`);
    const next = byName.get(ORDER[ORDER.indexOf(effective) + 1] ?? "free");
    return { current, status: company?.status ?? null, next: effective === "team" ? null : (next ?? null) };
  });
}

const money = (cents: number) => (cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`);
const count = (n: number) => n.toLocaleString("en-US");
export const dateOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function planLine(p: PlanRow): string {
  return `${p.name} (${money(p.priceCents)} a month: ${count(p.limits.calls)} tool calls, ${count(p.limits.reports)} reports, ${count(p.limits.importRows)} imported rows)`;
}

// The link where an admin pays, for a limit message. One Checkout session is
// shared by every message for the next half hour, so a model that keeps
// hitting the limit doesn't make a Stripe session each time.
export async function upgradeLinkFor(tenant: TenantContext, plan: "pro" | "team"): Promise<string | null> {
  const usage = companyUsage(tenant);
  const saved = await usage.savedLink(plan);
  if (saved) return saved;
  const link = await createCheckoutLink(tenant, plan);
  if (link.kind === "contract") return null;
  if (link.kind === "checkout") await usage.saveLink(plan, link.url, Date.parse(link.expiresAt));
  return link.url;
}

// What to do about it: the way out, written for the model to pass on.
async function wayOut(tenant: TenantContext, view: PlanView): Promise<string> {
  const reset = dateOf(nextResetAt(Date.now()));
  if (!view.next) {
    return `Your company is on the highest plan, so the count starts again on ${reset}. If it needs more before then, contact your Stockroom contact.`;
  }
  const next = view.next;
  if (tenant.role !== "admin") {
    return `The count starts again on ${reset}. To get more now, ask a company admin to upgrade to ${planLine(next)}: an admin can ask for that in the chat, and pays on a Stripe page outside the chat.`;
  }
  let url: string | null = null;
  try {
    url = await upgradeLinkFor(tenant, next.plan as "pro" | "team");
  } catch (err) {
    // Say so in the logs, not to the model; the plain next step below still works.
    console.error(JSON.stringify({ event: "upgrade_link_failed", ...safeDbErrorFields(err) }));
  }
  const how = url
    ? `Give the admin this link to open in their browser: ${url} (it works for one hour). The chat never sees card details, and the plan changes only after Stripe confirms the payment.`
    : "Call upgrade_plan to get the Stripe link (the admin pays on a Stripe page outside the chat).";
  return `The count starts again on ${reset}. To get more now, upgrade to ${planLine(next)}. ${how}`;
}

export type Refused = { kind: UsageKind; used: number; limit: number; wanted: number };

// The refusal: says what was used, that nothing was done, the way out and
// that the two tools above still work.
export async function limitReached(tenant: TenantContext, view: PlanView, tool: string, refused: Refused): Promise<ToolError> {
  const plan = view.current?.name;
  const intro =
    refused.kind === "calls"
      ? `Nothing was done: your company has used all ${count(refused.limit)} tool calls its ${plan} plan includes this month.`
      : refused.kind === "reports"
        ? `Nothing was done: your ${plan} plan includes ${count(refused.limit)} yearly sales reports a month, and ${count(refused.used)} ${refused.used === 1 ? "has" : "have"} been used.`
        : `Nothing was imported: this import has ${count(refused.wanted)} rows, but your ${plan} plan has room for ${count(Math.max(refused.limit - refused.used, 0))} more imported rows this month (${count(refused.used)} of ${count(refused.limit)} used).`;
  const text = `${intro} ${await wayOut(tenant, view)} get_my_plan and upgrade_plan still work.`;
  return { ...toolError(text), _meta: { "stockroom/refusal": "plan_limit_reached" } } as ToolError;
}

const unavailable = (tool: string) => toolError(`Nothing was done: ${tool} couldn't start just now, because your company's plan couldn't be checked. Try it again in a moment.`);

// The first thing every tool call does (after the per-user rate limits).
// Returns the refusal to send back, or null to carry on.
export async function planCheck(tool: string): Promise<ToolError | null> {
  if (EXEMPT_TOOLS.has(tool)) return null;
  const tenant = getTenant();
  let view: PlanView;
  try {
    view = await currentPlan(tenant);
  } catch (err) {
    // Can't read the plan, so don't guess: refuse, like writeLimit does.
    console.error(JSON.stringify({ event: "plan_check_error", tool, ...safeDbErrorFields(err) }));
    return unavailable(tool);
  }
  if (!view.current) return null;
  const { limits } = view.current;
  const usage = companyUsage(tenant);
  try {
    // A call that needs a report first checks the report is left, without
    // counting it (it is counted when the run starts), and without counting
    // the call if it can't go ahead.
    const needs = NEEDS[tool];
    if (needs) {
      const { usage: used } = await usage.peek();
      for (const kind of Object.keys(needs) as UsageKind[]) {
        const wanted = needs[kind] ?? 0;
        if (used[kind] + wanted > limits[kind]) return await limitReached(tenant, view, tool, { kind, used: used[kind], limit: limits[kind], wanted });
      }
    }
    const spent = await usage.spend({ calls: 1 }, limits);
    if (!spent.ok) return await limitReached(tenant, view, tool, { kind: spent.kind, used: spent.used, limit: spent.limit, wanted: 1 });
    return null;
  } catch (err) {
    console.error(JSON.stringify({ event: "usage_error", tool, ...safeDbErrorFields(err) }));
    return unavailable(tool);
  }
}

// Counts a report or the rows of an import at the moment it is really
// started, and refuses if the month's allowance went while the caller waited
// (two admins at once, or a long confirmation).
export async function chargeUsage(tool: string, kind: "reports" | "importRows", amount: number): Promise<ToolError | null> {
  const tenant = getTenant();
  try {
    const view = await currentPlan(tenant);
    if (!view.current) return null;
    const spent = await companyUsage(tenant).spend({ [kind]: amount }, view.current.limits);
    if (spent.ok) return null;
    return await limitReached(tenant, view, tool, { kind: spent.kind, used: spent.used, limit: spent.limit, wanted: amount });
  } catch (err) {
    console.error(JSON.stringify({ event: "usage_error", tool, ...safeDbErrorFields(err) }));
    return unavailable(tool);
  }
}

// Gives the allowance back when a start that was already counted failed.
export async function refundUsage(kind: "reports" | "importRows", amount: number): Promise<void> {
  try {
    await companyUsage(getTenant()).refund(kind, amount);
  } catch (err) {
    console.error(JSON.stringify({ event: "usage_refund_error", kind, ...safeDbErrorFields(err) }));
  }
}

// How much of the month an action would use, for the question that asks
// before it runs. `refusal` is set if the action doesn't fit at all.
export type Share = { refusal: ToolError | null; sentence: string | null; large: boolean };

export async function shareOf(tool: string, kind: "reports" | "importRows", amount: number): Promise<Share> {
  const tenant = getTenant();
  try {
    const view = await currentPlan(tenant);
    if (!view.current) return { refusal: null, sentence: null, large: false };
    const limit = view.current.limits[kind];
    const { usage } = await companyUsage(tenant).peek();
    if (usage[kind] + amount > limit) {
      return { refusal: await limitReached(tenant, view, tool, { kind, used: usage[kind], limit, wanted: amount }), sentence: null, large: false };
    }
    const pct = Math.max(1, Math.round((amount / limit) * 100));
    const left = limit - usage[kind] - amount;
    return {
      refusal: null,
      sentence: `This uses ${count(amount)} of your company's ${count(limit)} ${LABEL[kind]} a month on the ${view.current.name} plan (${pct}% of the month), and leaves ${count(left)} until ${dateOf(nextResetAt(Date.now()))}.`,
      large: amount / limit >= LARGE_SHARE,
    };
  } catch (err) {
    console.error(JSON.stringify({ event: "usage_error", tool, ...safeDbErrorFields(err) }));
    return { refusal: unavailable(tool), sentence: null, large: false };
  }
}

export { money, count, planLine };
