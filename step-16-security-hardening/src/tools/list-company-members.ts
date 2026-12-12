import { redactedMessage } from "../redact";
import { readScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { quote, untrustedResult } from "../untrusted";
import { getTenant } from "../tenant";
import { listMembers } from "../auth/members";
import { toolError } from "./errors";
import { requireAdmin } from "./require-admin";

// Step 16: strict, so an argument this tool doesn't have (a company ID, say)
// is refused instead of quietly dropped.
const inputSchema = z.strictObject({
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("How many members to return, 1 to 100. Admins come first, then everyone else by name."),
});

const memberSchema = z.object({
  name: z.string(),
  email: z.string(),
  role: z.string().describe("admin or member"),
  joinedAt: z.string().describe("When they joined the company (ISO 8601)."),
});
const outputSchema = z.object({
  members: z.array(memberSchema),
  more: z.boolean().describe("True when the company has more members than were returned."),
});

export function registerListCompanyMembers(server: McpServer): void {
  server.registerTool(
    "list_company_members",
    {
      scopeChallenge: readScope(),
      title: "List the people in my company (admins only)",
      description:
        "Lists the people in the signed-in user's company, with each person's name, email, role (admin or member) and join date. Only company admins may use it; for anyone else it returns a 403 error, which you should pass on plainly rather than retry. It always lists the user's own company and takes no company ID.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit }) => {
      // The role was read from the membership table for this very request
      // (src/tenant/context.ts), so a demoted admin is refused at once.
      const tenant = getTenant();
      const refused = requireAdmin(tenant, "list the company's members");
      if (refused) return refused;

      let page;
      try {
        page = await listMembers(tenant.orgId, limit);
      } catch (err) {
        console.error(JSON.stringify({ event: "members_query_error", message: redactedMessage(err) }));
        return toolError("The member list couldn't be read just now. Nothing was changed. Try list_company_members again in a moment.");
      }

      // Step 16: a display name is whatever the person typed at sign-up, so
      // it is quoted and marked as data (src/untrusted.ts).
      const lines = page.members.map((m) => `- ${quote(m.name)} <${m.email}>, ${m.role}`);
      const more = page.more ? `\nThere are more members; call again with a higher limit (up to 100).` : "";
      return untrustedResult(`${page.members.length} member(s) in your company:\n${lines.join("\n")}${more}`, page, ["members[].name"]);
    },
  );
}
