import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { askedLine, papersCounted } from "../asked";
import { partName } from "../class-lock";
import { slosOf } from "../content";
import { forTenant } from "../db/tenant";
import { filterInputs } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { PROGRESS_URI } from "../ui/widgets";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, READ_HINTS, subjectInput } from "./inputs";

// The SLO list a student asks to see, as a card. An assistant given the lines
// rewrites them, whatever the result tells it, so here Slate draws them itself.
// It has the name students say: Claude searches tool names for the words in the
// request, so "list the SLOs" went to the lookup when that had this name.
// find_slo is the lookup, where a card would be in the way.

const outputSchema = z.object({
  how_to_show: z.string().describe("What is already on the screen."),
  subject: z.string(),
  part: z.string().describe("Such as SSC Part II."),
  total: z.number(),
  wording: z.enum(["official", "slate_short"]).describe("AKU-EB's own words, or Slate's."),
  slos: z.array(
    z.object({
      slo: z.string(),
      text: z.string(),
      grade: z.number(),
      topic: z.number(),
      topic_title: z.string(),
      examined: z.boolean(),
      asked: z.string().describe("How often past papers asked it, with the years. Empty when there is no record."),
    }),
  ),
  papers_counted: z.array(z.number()).describe("The years of the past papers the counts come from."),
});

export function registerListSlos(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "list_slos",
    {
      title: "List the SLOs of a topic",
      description:
        "Lists the SLOs (Student Learning Outcomes) of a chapter or topic, as in \"list the SLOs for chemistry topic 12\", \"what SLOs are in topic 5\" or \"show me the syllabus of this chapter\". " +
        "Opens a card with every line, word for word, and how often past papers asked each one, with the years. The card is the whole list. A count of the past, never a prediction.",
      inputSchema: z.strictObject({ subject: subjectInput, level: levelInput, grade: filterInputs.grade, topic: filterInputs.topic }),
      outputSchema,
      annotations: READ_HINTS,
      _meta: { ui: { resourceUri: PROGRESS_URI } },
    },
    async ({ subject, level, grade, topic }) => {
      const tenant = getTenant();
      try {
        const at = { subject, level: level ?? null, grade: grade ?? null };
        const { rows, papers } = await forTenant(tenant, async (c) => {
          const rows = await slosOf(c, { ...at, topic: topic ?? null });
          return { rows, papers: rows.some((r) => r.asked) ? await papersCounted(c, at) : [] };
        });
        if (rows.length === 0) return toolError(`Slate has no SLOs for that in ${subject}. Leave out grade and topic to see them all.`);
        const slos = rows.map((r) => ({
          slo: r.code,
          text: r.official_text ?? r.text,
          grade: r.grade,
          topic: r.topic,
          topic_title: r.topic_title,
          examined: r.examined,
          asked: askedLine(r.asked),
        }));
        // One line in Slate's words makes the whole list Slate's.
        const wording = rows.every((r) => r.official_text) ? ("official" as const) : ("slate_short" as const);
        const part = [...new Set(rows.map((r) => partName(r.grade)))].join(" and ");
        const how_to_show =
          `The student already sees a card with all ${slos.length} SLO lines, word for word. Don't write the list again, and don't reword a line. Say what the card shows in one sentence, then ask which SLO to start with. ` +
          "If this app shows no cards, copy every line from the text exactly instead.";
        const text = `${how_to_show}\n\n${subject}, ${part}: ${slos.length} SLOs\n${slos.map((s, i) => `${i + 1}. ${s.slo}: ${s.text}${s.asked ? ` (${s.asked})` : ""}`).join("\n")}`;
        return { content: [{ type: "text", text }], structuredContent: { how_to_show, subject, part, total: slos.length, wording, slos, papers_counted: papers } };
      } catch (err) {
        return databaseUnavailable("list_slos", err);
      }
    },
  );
  scopeAppTool(tool, readScope());
}
