import { z } from "zod";
import { TenantEnvelopeSchema } from "../tenant/envelope";

// What a report run is started with. The envelope is step 7's: it is built from
// the verified token, never from tool input, and says who the work is for. It
// is not permission; the steps check that again when they run.
export const SalesReportParamsSchema = z.object({
  envelope: TenantEnvelopeSchema,
  // Also the Workflow instance ID and the reports row's key.
  reportId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
});
export type SalesReportParams = z.infer<typeof SalesReportParamsSchema>;

// The event approve_report sends to a waiting run. Event types may not contain
// dots. approverId comes from the approver's verified token; like the envelope,
// it says who, not what they may do: the publish step checks that again.
export const APPROVAL_EVENT = "report-approval";
export const ApprovalSchema = z.object({ approverId: z.string().min(1) });
export type Approval = z.infer<typeof ApprovalSchema>;
