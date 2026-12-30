import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { practiceStates, PracticeStateSchema } from "../practice";
import { ElsewhereSchema, filterInputs, MAX_SLOS, progressElsewhere, sloLine, sloProgress, SloProgressSchema } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { PROGRESS_URI } from "../ui/widgets";
import { databaseUnavailable } from "./errors";

const ANSWERS_NOTE = "These are marks only. To show or go over what the student got wrong, call my_mistakes: it has each question, their own answer and the right one.";

const outputSchema = z.object({
  note: z.string().describe("Where the student's own answers are."),
  slos: z.array(SloProgressSchema).describe("One line per SLO attempted, weakest first."),
  more: z.boolean().describe("True when there are more SLOs than shown; a subject or topic filter narrows them."),
  practice: z.array(PracticeStateSchema).describe("Practice states from short tests, weak first. The questions are unchecked, so these are kept apart from the marks."),
  elsewhere: z.array(ElsewhereSchema).describe("Marks or short tests saved in another part or subject, which the grade and subject inputs open."),
});

export function registerMyProgress(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "my_progress",
    {
      title: "My progress",
      description:
        "Shows progress in practice, as in \"how am I doing\", \"show my progress\" or \"where am I weak\". Shows marks only, not the questions or what the student wrote. " +
        "Shows the signed-in person's own marks for each SLO (Student Learning Outcome), weakest first. Marks are practice estimates, not AKU-EB grades. Short test results are listed apart, as practice and not marks: learning, passed or weak. Opens on the part they study now; an earlier part opens by its grade.",
      inputSchema: z.strictObject(filterInputs),
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: PROGRESS_URI } },
    },
    async (filter) => {
      const tenant = getTenant();
      try {
        const { rows, practice, elsewhere } = await forTenant(tenant, async (client) => ({ rows: await sloProgress(client, tenant, filter), practice: await practiceStates(client, tenant, filter), elsewhere: await progressElsewhere(client, tenant, filter) }));
        const slos = rows.slice(0, MAX_SLOS);
        const more = rows.length > MAX_SLOS;
        const text = slos.length === 0
          ? "No practice attempts are saved here yet."
          : `Practice marks by SLO, weakest first:\n${slos.slice(0, 20).map(sloLine).join("\n")}${slos.length > 20 ? `\n(${slos.length - 20} more in the structured result.)` : ""}`;
        const states = practice.length
          ? `\n\nShort tests, practice and not marks (the questions are unchecked, so never add these to the marks above or call them a score):\n${practice.slice(0, 20).map((p) => `- ${p.subject} SLO ${p.slo} (topic ${p.topic}): ${p.state}${p.weak_results > 1 ? `, weak ${p.weak_results} times` : ""}`).join("\n")}${practice.length > 20 ? `\n(${practice.length - 20} more in the structured result.)` : ""}`
          : "";
        const other = elsewhere.length
          ? `\n\nAlso saved: ${elsewhere.map((e) => `${e.slos} SLO(s) in ${e.subject}, ${e.part} (grade ${e.grade})`).join("; ")}. Tell the student, and call my_progress with that subject and grade if they want them.`
          : "";
        return { content: [{ type: "text", text: `${text}${states}${other}\n\n${ANSWERS_NOTE}` }], structuredContent: { note: ANSWERS_NOTE, slos, more, practice, elsewhere } };
      } catch (err) {
        return databaseUnavailable("my_progress", err);
      }
    },
  );
  scopeAppTool(tool, readScope());
}
