import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirm, confirmationInputs } from "../confirm";
import { forTenant } from "../db/tenant";
import { writeScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable } from "./errors";

const inputSchema = z.strictObject({ ...confirmationInputs });
const outputSchema = z.object({ deleted: z.number().describe("How many saved attempts were deleted.") });

export function registerDeleteMyData(server: McpServer): void {
  server.registerTool(
    "delete_my_data",
    {
      scopeChallenge: writeScope(),
      title: "Delete my study records",
      description:
        "Permanently deletes every practice attempt and mark saved for the signed-in person, the answers they wrote that were kept for review, their short test results and saved drawings, and their part and subjects, so their progress starts again from nothing. " +
        "It keeps their sign-in account, plan and payment records. It can't be undone. The first call changes nothing and returns a confirmation request.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation_token, confirm_text }, ctx) => {
      const tenant = getTenant();
      try {
        const confirmed = await confirm(
          ctx,
          {
            tool: "delete_my_data",
            args: {},
            word: "DELETE",
            action: "This permanently deletes all your saved practice attempts, marks and short test results. It can't be undone.",
          },
          { confirmation_token, confirm_text },
        );
        if (!confirmed.ok) return confirmed.result;

        const deleted = await forTenant(tenant, async (c) => {
          await c.query("DELETE FROM study_profiles WHERE org_id = $1 AND user_id = $2", [tenant.orgId, tenant.userId]);
          await c.query("DELETE FROM slo_drawings WHERE org_id = $1 AND user_id = $2", [tenant.orgId, tenant.userId]);
          await c.query("DELETE FROM practice_states WHERE org_id = $1 AND user_id = $2", [tenant.orgId, tenant.userId]);
          await c.query("DELETE FROM answer_records WHERE org_id = $1 AND user_id = $2", [tenant.orgId, tenant.userId]);
          await c.query("DELETE FROM marking_checks WHERE org_id = $1 AND user_id = $2", [tenant.orgId, tenant.userId]);
          return (await c.query("DELETE FROM attempts WHERE org_id = $1 AND user_id = $2", [tenant.orgId, tenant.userId])).rowCount ?? 0;
        });
        return {
          content: [{ type: "text", text: `Deleted ${deleted} saved attempt${deleted === 1 ? "" : "s"}. Your progress starts again from nothing.` }],
          structuredContent: { deleted },
        };
      } catch (err) {
        return databaseUnavailable("delete_my_data", err);
      }
    },
  );
}
