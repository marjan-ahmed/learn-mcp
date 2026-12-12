import { writeScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  cancelPendingInvitations,
  deleteMembership,
  findMembershipByEmail,
  normalizeEmail,
} from "../auth/invitations";
import { confirm, confirmationInputs } from "../confirm";
import { getTenant } from "../tenant";
import { toolError } from "./errors";
import { requireAdmin } from "./require-admin";
import { writeLimit } from "./write-limit";

const inputSchema = z.strictObject({
  email: z
    .email()
    .max(254)
    .describe("The member's work email address, exactly as list_company_members shows it."),
  // Step 16: the two-call confirmation for clients without elicitation (src/confirm.ts).
  ...confirmationInputs,
});

const outputSchema = z.object({
  email: z.string(),
  removed: z.literal(true),
});

export function registerRemoveMember(server: McpServer): void {
  server.registerTool(
    "remove_member",
    {
      scopeChallenge: writeScope(),
      title: "Remove someone from the company (admins only)",
      description:
        "Removes a person from the signed-in user's company by email. Their membership is deleted, so their very next call is refused even if their access token hasn't expired; any pending invitation for them is canceled too. Only company admins may use it; for anyone else it returns a 403 error, which you should pass on plainly rather than retry. Admins cannot remove themselves, so a company always keeps an admin. It takes an email, never a company or user ID. The person who asked must confirm by typing the member's email: the first call changes nothing and asks them (a form, or a confirmation_token to send back with confirm_text).",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        // It removes someone's access.
        destructiveHint: true,
        // Removing the same person again leaves them removed.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ email, confirmation_token, confirm_text }, ctx) => {
      const limited = await writeLimit("remove_member");
      if (limited) return limited;
      const tenant = getTenant();
      const refused = requireAdmin(tenant, "remove a member");
      if (refused) return refused;

      const normalized = normalizeEmail(email);

      try {
        const found = await findMembershipByEmail(tenant.orgId, normalized);
        if (!found) {
          // Same words whether the address has no account or simply isn't in
          // this company: an admin learns nothing about other companies' users.
          return toolError(`${normalized} is not a member of your company. Nothing was changed.`);
        }
        if (found.user.id === tenant.userId) {
          return toolError(
            "You can't remove yourself. Ask another admin of your company to remove you, so the company always keeps an admin.",
          );
        }

        // Step 16: ask the person before anything changes. The digest covers
        // the normalized email, so a confirmation for one person can't remove another.
        const confirmed = await confirm(
          ctx,
          {
            tool: "remove_member",
            args: { email: normalized },
            word: normalized,
            action: `This removes ${normalized} from your company. They lose access on their very next call and must be invited again to come back.`,
          },
          { confirmation_token, confirm_text },
        );
        if (!confirmed.ok) return confirmed.result;

        // Delete the membership first: that is the access change. Canceling a
        // pending invitation afterwards is cleanup, so a failure there must not
        // turn a successful removal into an error.
        await deleteMembership(tenant.orgId, found.user.id);
        try {
          await cancelPendingInvitations(tenant.orgId, normalized);
        } catch (err) {
          console.error(JSON.stringify({ event: "remove_member_invite_cleanup_error", code: (err as { code?: string }).code }));
        }

        return {
          content: [
            {
              type: "text",
              text: `Removed ${normalized} from your company. Their next call is refused, even if their token hasn't expired.`,
            },
          ],
          structuredContent: { email: normalized, removed: true as const },
        };
      } catch (err) {
        console.error(JSON.stringify({ event: "remove_member_error", code: (err as { code?: string }).code }));
        return toolError("The member couldn't be removed just now. Nothing was changed. Try remove_member again in a moment.");
      }
    },
  );
}
