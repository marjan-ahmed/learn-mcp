import { writeScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  cancelInvitation,
  createInvitation,
  findMembershipByEmail,
  findPendingInvitation,
  normalizeEmail,
} from "../auth/invitations";
import { getTenant } from "../tenant";
import { toolError } from "./errors";
import { requireAdmin } from "./require-admin";
import { writeLimit } from "./write-limit";

const INVITATION_DAYS = 7;

const inputSchema = z.strictObject({
  email: z
    .email()
    .max(254)
    .describe("The invitee's work email address. Match the address they will sign in with."),
  role: z
    .enum(["admin", "member"])
    .default("member")
    .describe("The role they get when they accept. member is the safe default; admin can change settings and manage members."),
});

const outputSchema = z.object({
  email: z.string(),
  role: z.string(),
  status: z.literal("pending"),
  expires_at: z.string().describe("When the invitation stops working (ISO 8601)."),
  accept_url: z.string().describe("The link to give the invitee. Stockroom sends no email itself."),
});

function acceptUrl(invitationId: string): string {
  const url = new URL("/accept-invitation", env.BETTER_AUTH_URL);
  url.searchParams.set("id", invitationId);
  return url.toString();
}

function inviteText(email: string, role: string, url: string, expiresAt: string, existing: boolean): string {
  const intro = existing
    ? `An invitation for ${email} was already pending, so nothing new was created.`
    : `Invitation created for ${email} as ${role}.`;
  return `${intro}\n\nSend the person this link: ${url}\n\nThey must open it while signed in to Stockroom, and their account's email must be verified. Stockroom sends no email itself, so pass the link on yourself. The link stops working on ${expiresAt}.`;
}

export function registerInviteMember(server: McpServer): void {
  server.registerTool(
    "invite_member",
    {
      scopeChallenge: writeScope(),
      title: "Invite someone to the company (admins only)",
      description:
        "Creates an invitation for an email address to join the signed-in user's company with the given role. Only company admins may use it; for anyone else it returns a 403 error, which you should pass on plainly rather than retry. Stockroom sends no email: the tool returns an accept link that the admin must give the invitee. The invitee accepts on the server's page while signed in with that email, and the address must be verified. It takes an email, never a company or user ID. If a pending invitation already exists, it returns that invitation instead of making a second one.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        // The same call for the same email returns the same pending invitation.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ email, role }) => {
      const limited = await writeLimit("invite_member");
      if (limited) return limited;
      const tenant = getTenant();
      const refused = requireAdmin(tenant, "invite a member");
      if (refused) return refused;

      const normalized = normalizeEmail(email);

      try {
        const existingMember = await findMembershipByEmail(tenant.orgId, normalized);
        if (existingMember) {
          return toolError(
            `${normalized} is already a member of your company. Use list_company_members to see their current role.`,
          );
        }

        let pending = await findPendingInvitation(tenant.orgId, normalized);
        const now = Date.now();
        if (pending && new Date(pending.expiresAt).getTime() <= now) {
          // Expired invitations are canceled, never accepted later.
          await cancelInvitation(pending.id);
          pending = null;
        }
        if (pending) {
          const expiresAt = new Date(pending.expiresAt).toISOString();
          return {
            content: [
              {
                type: "text",
                text: inviteText(normalized, pending.role ?? "member", acceptUrl(pending.id), expiresAt, true),
              },
            ],
            structuredContent: {
              email: normalized,
              role: pending.role ?? "member",
              status: "pending" as const,
              expires_at: expiresAt,
              accept_url: acceptUrl(pending.id),
            },
          };
        }

        const expiresAt = new Date(now + INVITATION_DAYS * 24 * 60 * 60 * 1000);
        const invitation = await createInvitation({
          orgId: tenant.orgId,
          email: normalized,
          role,
          inviterId: tenant.userId,
          expiresAt,
        });

        return {
          content: [
            {
              type: "text",
              text: inviteText(normalized, role, acceptUrl(invitation.id), expiresAt.toISOString(), false),
            },
          ],
          structuredContent: {
            email: normalized,
            role,
            status: "pending" as const,
            expires_at: expiresAt.toISOString(),
            accept_url: acceptUrl(invitation.id),
          },
        };
      } catch (err) {
        console.error(JSON.stringify({ event: "invite_member_error", code: (err as { code?: string }).code }));
        return toolError("The invitation couldn't be created just now. Nothing was changed. Try invite_member again in a moment.");
      }
    },
  );
}
