import { currentPlan } from "./enforce";

// Authority at run time, for the plan (AGENTS.md "Multi-tenancy"; book lesson
// 20.14): a queued import or a running report can outlast the request that
// started it by minutes or days, and the company may have cancelled in the
// meantime. So before each consequential step the work asks Neon NOW whether
// the company's plan still includes what the work does, instead of trusting
// the plan it had when the work began.
//
// "Includes" means the plan has an allowance for it at all (reports, imported
// rows). It does not re-count the month's use: the allowance was counted when
// the work was started, and finishing it doesn't use more.
//
// If the plan can't be read, this throws, and the queue message or Workflow
// step is retried; it never lets the work through unchecked.
export async function planStillIncludes(orgId: string, tier: "shared" | "enterprise", kind: "reports" | "importRows"): Promise<boolean> {
  const view = await currentPlan({ orgId, tier });
  // An enterprise company's plan is its contract, not a subscription.
  if (!view.current) return true;
  return view.current.limits[kind] > 0;
}
