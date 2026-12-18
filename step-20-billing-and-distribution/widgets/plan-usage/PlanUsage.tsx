import { Notice, Panel } from "../shared/components";
import { formatCount } from "../shared/format";
import { textOf } from "../shared/tool-result";
import { plain } from "../shared/untrusted";
import { useStockroomApp } from "../shared/use-stockroom-app";

// Shows the company's plan and how much of this month it has used (get_my_plan).
//
// It only shows numbers. There is deliberately no button that pays or
// upgrades: money moves only on Stripe's own page, which the server opens for
// an admin through upgrade_plan, and card details are never typed into the
// chat or into this page. The page holds no data of its own and calls nothing.

type Allowance = { kind: "calls" | "reports" | "importRows"; label: string; used: number; limit: number };
type Plan = {
  plan: string;
  plan_name: string;
  price_per_month: number | null;
  subscription_status: string | null;
  metered: boolean;
  resets_at: string;
  allowances: Allowance[];
  next_plan: { name: string; price_per_month: number; summary: string } | null;
  can_upgrade: boolean;
};

const isPlan = (d: unknown): d is Plan =>
  typeof d === "object" && d !== null && typeof (d as Plan).plan_name === "string" && Array.isArray((d as Plan).allowances) && typeof (d as Plan).resets_at === "string";

// "2027-01-01T00:00:00.000Z" -> "1 Jan 2027", in UTC like the server's month.
const dateOf = (iso: string, locale: string | undefined) =>
  new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

export function PlanUsage() {
  const { connectError, result, cancelled, hostContext } = useStockroomApp("Stockroom plan and usage");
  const locale = hostContext?.locale;

  if (connectError) return <Notice kind="error">{connectError.message}</Notice>;
  if (cancelled) return <Notice kind="note">The plan check was cancelled.</Notice>;
  if (!result) return <Notice kind="loading">Reading your plan…</Notice>;
  if (result.isError) return <Notice kind="error">{textOf(result)}</Notice>;
  const data = result.structuredContent;
  if (!isPlan(data)) return <Notice kind="error">The plan's details couldn't be read.</Notice>;

  const price = data.price_per_month === null ? null : data.price_per_month === 0 ? "Free" : `$${data.price_per_month} a month`;
  return (
    <Panel
      title={`${plain(data.plan_name)} plan`}
      scope={data.metered ? `Used this month. The count starts again on ${dateOf(data.resets_at, locale)}.` : null}
      aside={price ? <span className="pu-price">{price}</span> : null}
      footer={
        data.metered && data.next_plan ? (
          <p className="pu-next">
            {data.can_upgrade
              ? `Need more? Ask Claude to upgrade the plan to ${plain(data.next_plan.name)}. You pay on a Stripe page, never in the chat.`
              : `Need more? Ask a company admin to upgrade to ${plain(data.next_plan.name)}.`}
          </p>
        ) : null
      }
    >
      {!data.metered ? (
        <Notice kind="note" inline>
          Your plan is your company's contract with Stockroom, so its use isn't counted here.
        </Notice>
      ) : (
        <ul className="pu-meters">
          {data.allowances.map((a) => {
            const share = a.limit > 0 ? Math.min(100, (a.used / a.limit) * 100) : a.used > 0 ? 100 : 0;
            const full = a.limit === 0 || a.used >= a.limit;
            return (
              <li key={a.kind} className="pu-meter">
                <div className="pu-line">
                  <span>{plain(a.label)}</span>
                  <span className={full ? "pu-full" : undefined}>
                    {formatCount(a.used, locale)} of {formatCount(a.limit, locale)}
                    {a.limit === 0 ? " (not in this plan)" : full ? " (used up)" : ""}
                  </span>
                </div>
                <div className="pu-bar" role="meter" aria-label={a.label} aria-valuemin={0} aria-valuemax={a.limit} aria-valuenow={Math.min(a.used, a.limit)}>
                  <span style={{ inlineSize: `${share}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {data.subscription_status && data.subscription_status !== "active" && (
        <Notice kind="note" inline>
          Subscription status at Stripe: {plain(data.subscription_status, 40)}.
        </Notice>
      )}
    </Panel>
  );
}
