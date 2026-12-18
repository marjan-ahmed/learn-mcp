import type { InputRequiredResult, ServerContext } from "@modelcontextprotocol/server";
import { confirm, type ConfirmationInputs } from "../confirm";
import type { ReportBilling } from "../reports/start";
import type { ToolError } from "../tools/errors";
import { chargeUsage, refundUsage, shareOf } from "./enforce";

// Step 20: before an action that uses a large share of the month's plan, the
// person is told how much it will use and asked first. It is the same
// confirmation as steps 16 and 19 (src/confirm.ts): a form for a client that
// can show one, and a short code to send back for one that can't, both sealed
// to this company, user, tool and arguments, and each used once.
//
// "Large" is LARGE_SHARE of the month's allowance (src/billing/enforce.ts):
// 5%. On Pro that is one report of its 20, or 1,000 imported rows of its
// 20,000. On Team one report is 1%, so reports start without a question there.

// The yearly report tools. Returns what to send back instead of starting
// (a refusal, or the question), or null to go ahead.
export async function confirmReportShare(
  ctx: ServerContext,
  tool: "start_sales_report" | "generate_sales_report",
  year: number,
  inputs: ConfirmationInputs,
): Promise<ToolError | InputRequiredResult | null> {
  const share = await shareOf(tool, "reports", 1);
  if (share.refusal) return share.refusal;
  if (!share.large || !share.sentence) return null;
  const confirmed = await confirm(
    ctx,
    {
      tool,
      args: { year },
      word: String(year),
      action: `This starts the ${year} yearly sales report. ${share.sentence} (If that year's report is already being built, no new one starts and nothing is used.)`,
    },
    inputs,
  );
  return confirmed.ok ? null : confirmed.result;
}

// What startReport calls when a new run is really about to be created.
export const reportBilling = (tool: string): ReportBilling => ({
  charge: () => chargeUsage(tool, "reports", 1),
  refund: () => refundUsage("reports", 1),
});
