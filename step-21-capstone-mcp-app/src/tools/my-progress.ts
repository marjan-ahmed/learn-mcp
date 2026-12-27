import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { filterInputs, MAX_SLOS, sloLine, sloProgress, SloProgressSchema } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { PROGRESS_URI } from "../ui/widgets";
import { databaseUnavailable } from "./errors";

const outputSchema = z.object({
  slos: z.array(SloProgressSchema).describe("One line per SLO attempted, weakest first."),
  more: z.boolean().describe("True when there are more SLOs than shown; a subject or topic filter narrows them."),
});

export function registerMyProgress(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "my_progress",
    {
      title: "My progress",
      description:
        "Looks back at past practice: for a student who asks how they are doing or where they are weak. " +
        "Shows the signed-in person's own marks for each SLO (Student Learning Outcome), weakest first. Marks are practice estimates, not AKU-EB grades.",
      inputSchema: z.strictObject(filterInputs),
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: PROGRESS_URI } },
    },
    async (filter) => {
      const tenant = getTenant();
      try {
        const rows = await forTenant(tenant, (client) => sloProgress(client, tenant, filter));
        const slos = rows.slice(0, MAX_SLOS);
        const more = rows.length > MAX_SLOS;
        const text = slos.length === 0
          ? "No practice attempts are saved here yet."
          : `Practice marks by SLO, weakest first:\n${slos.slice(0, 20).map(sloLine).join("\n")}${slos.length > 20 ? `\n(${slos.length - 20} more in the structured result.)` : ""}`;
        return { content: [{ type: "text", text }], structuredContent: { slos, more } };
      } catch (err) {
        return databaseUnavailable("my_progress", err);
      }
    },
  );
  scopeAppTool(tool, readScope());
}
