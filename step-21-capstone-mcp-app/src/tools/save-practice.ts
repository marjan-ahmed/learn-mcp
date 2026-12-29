import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { savePractice, STATES } from "../practice";
import { filterInputs } from "../progress";
import { scopeAppTool, writeScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable } from "./errors";
import { subjectInput } from "./inputs";

// The test card's own tool, hidden from the model: keeps how each SLO went in a
// short test. The card marked the questions and nobody checked them, so this is a
// practice state and never a mark. It holds no question and no answer.

const result = z
  .strictObject({
    slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/),
    right: z.number().int().min(0).max(15),
    answered: z.number().int().min(1).max(15).describe("Multiple choice questions answered on this SLO. Blank ones don't count."),
  })
  .refine((r) => r.right <= r.answered, "right can't be more than answered.");

export function registerSavePractice(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "save_practice",
    {
      title: "Save a short test as practice",
      description: "Keeps how each SLO went in a short test as learning, passed or weak, for the test card. It is practice, not a mark, and is kept apart from the person's progress. The same test counts once.",
      inputSchema: z.strictObject({
        test_id: z.uuid(),
        subject: subjectInput,
        grade: filterInputs.grade.unwrap(),
        results: z.array(result).min(1).max(15),
      }),
      outputSchema: z.object({ states: z.array(z.object({ slo: z.string(), state: z.enum(STATES) })) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ test_id, subject, grade, results }) => {
      const tenant = getTenant();
      try {
        const states = await forTenant(tenant, (c) => savePractice(c, tenant, test_id, { subject, grade }, results));
        return { content: [{ type: "text", text: `Kept as practice, not marks: ${states.map((s) => `SLO ${s.slo} ${s.state}`).join(", ") || "nothing"}.` }], structuredContent: { states } };
      } catch (err) {
        return databaseUnavailable("save_practice", err);
      }
    },
  );
  scopeAppTool(tool, writeScope());
}
