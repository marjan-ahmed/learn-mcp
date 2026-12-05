import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getCaller } from "../auth/caller";
import { listMembers } from "../auth/members";
import { toolError } from "../notes/errors";

const inputSchema = z.object({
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
      // (src/auth/caller.ts), so a demoted admin is refused at once. The check
      // lives here, in the handler, because a client can call any tool by
      // name whether or not it was shown in tools/list.
      const caller = getCaller();
      if (caller.role !== "admin") {
        return toolError(
          "403 Forbidden: only company admins can list the company's members, and you are a member. Ask an admin of your company if you need this list.",
        );
      }

      let page;
      try {
        page = await listMembers(caller.orgId, limit);
      } catch (err) {
        console.error(JSON.stringify({ event: "members_query_error", message: err instanceof Error ? err.message : String(err) }));
        return toolError("The member list couldn't be read just now. Nothing was changed. Try list_company_members again in a moment.");
      }

      const lines = page.members.map((m) => `- ${m.name} <${m.email}>, ${m.role}`);
      const more = page.more ? `\nThere are more members; call again with a higher limit (up to 100).` : "";
      return {
        content: [
          {
            type: "text",
            text: `${page.members.length} member(s) in your company:\n${lines.join("\n")}${more}`,
          },
        ],
        structuredContent: page,
      };
    },
  );
}
