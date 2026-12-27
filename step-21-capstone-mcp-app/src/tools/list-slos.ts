import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { slosOf, subjectList } from "../content";
import { forTenant } from "../db/tenant";
import { filterInputs } from "../progress";
import { readScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, READ_HINTS, subjectInput } from "./inputs";

const outputSchema = z.object({
  subjects: z.array(z.object({ subject: z.string(), level: z.string(), name: z.string() })).describe("Filled when no subject was asked for."),
  slos: z.array(
    z.object({
      slo: z.string(),
      text: z.string(),
      grade: z.number(),
      topic: z.number(),
      topic_title: z.string(),
      command_word: z.string(),
      level: z.string(),
      examined: z.boolean(),
      coverage: z.enum(["full", "partial", "not_covered"]),
      practice_questions: z.number(),
    }),
  ),
});

export function registerListSlos(server: McpServer): void {
  server.registerTool(
    "list_slos",
    {
      title: "List SLOs",
      description:
        "Lists the subjects Slate has, or the SLOs (Student Learning Outcomes) of one subject with each command word, how much of it " +
        "the approved book passages cover and how many practice questions there are. Start here when the SLO number isn't known.",
      inputSchema: z.strictObject({ subject: subjectInput.optional(), level: levelInput, grade: filterInputs.grade, topic: filterInputs.topic }),
      outputSchema,
      annotations: READ_HINTS,
      scopeChallenge: readScope(),
    },
    async ({ subject, level, grade, topic }) => {
      const tenant = getTenant();
      try {
        if (!subject) {
          const subjects = await forTenant(tenant, subjectList);
          const text = subjects.length ? `Subjects:\n${subjects.map((s) => `- ${s.subject} (${s.level}): ${s.name}`).join("\n")}` : "No subject is loaded yet.";
          return { content: [{ type: "text", text }], structuredContent: { subjects, slos: [] } };
        }
        const rows = await forTenant(tenant, (c) => slosOf(c, { subject, level: level ?? null, grade: grade ?? null, topic: topic ?? null }));
        if (rows.length === 0) return toolError(`Slate has no SLOs for that in ${subject}. Call list_slos with no arguments to see the subjects, or leave out grade and topic.`);
        const slos = rows.map((r) => ({
          slo: r.code,
          text: r.text,
          grade: r.grade,
          topic: r.topic,
          topic_title: r.topic_title,
          command_word: r.command_word,
          level: r.level,
          examined: r.examined,
          coverage: r.coverage,
          practice_questions: r.questions,
        }));
        const text = `${subject} SLOs:\n${slos
          .map((s) => `- ${s.slo} [${s.command_word}] ${s.text} (book coverage: ${s.coverage}${s.examined ? "" : ", not examined"}; ${s.practice_questions} questions)`)
          .join("\n")}`;
        return { content: [{ type: "text", text }], structuredContent: { subjects: [], slos } };
      } catch (err) {
        return databaseUnavailable("list_slos", err);
      }
    },
  );
}
