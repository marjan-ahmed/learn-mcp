import { redactedMessage } from "../redact";
import { readScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { quote } from "../untrusted";
import { listCompaniesForUser } from "../auth/members";
import { getTenant } from "../tenant";
import { toolError } from "./errors";

// The companies this person belongs to. It is a read of the caller's own
// memberships, never a company switch: a token speaks for the company chosen
// when the person connected, and only reconnecting starts a token for another
// one. That is why the tool takes no company argument and why its answer
// explains how to move.

const outputSchema = z.object({
  companies: z.array(
    z.object({
      name: z.string(),
      role: z.string().describe("admin or member"),
      current: z.boolean().describe("True for the company this connection is using."),
    }),
  ),
});

export function registerListMyCompanies(server: McpServer): void {
  server.registerTool(
    "list_my_companies",
    {
      scopeChallenge: readScope(),
      title: "List my companies",
      description:
        "Lists every company the signed-in user belongs to, with their role in each and which one this connection is currently using. Use it when someone asks which companies they can access or how to work in another one. It cannot switch companies: to use another, the person disconnects Stockroom in Claude or ChatGPT and connects it again, choosing that company at sign-in. It takes no company ID and reads only the user's own memberships.",
      inputSchema: z.strictObject({}),
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const tenant = getTenant();

      let companies;
      try {
        companies = await listCompaniesForUser(tenant.userId, tenant.orgId);
      } catch (err) {
        console.error(
          JSON.stringify({ event: "companies_query_error", message: redactedMessage(err) }),
        );
        return toolError("Your companies couldn't be read just now. Nothing was changed. Try list_my_companies again in a moment.");
      }

      const lines = companies.map(
        // Step 16: a company's name was typed by a person; quoted as data (src/untrusted.ts).
        (c) => `- ${quote(c.name)} (${c.role})${c.current ? " — the company this connection is using" : ""}`,
      );
      const current = companies.find((c) => c.current)?.name;
      const others = companies.filter((c) => !c.current).length;
      let text = `You belong to ${companies.length} compan${companies.length === 1 ? "y" : "ies"}:\n${lines.join("\n")}`;
      if (others > 0) {
        text += `\n\nThis connection is using ${current}. To work in another company, disconnect Stockroom in Claude or ChatGPT and connect it again; sign-in asks which company you want, and the new connection speaks for that one. No tool can change the company a token speaks for.`;
      } else {
        text += `\n\nThis connection is using ${current}, your only company.`;
      }

      return {
        content: [{ type: "text", text }],
        structuredContent: {
          companies: companies.map(({ name, role, current }) => ({ name, role, current })),
        },
      };
    },
  );
}
