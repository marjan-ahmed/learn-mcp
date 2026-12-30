import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { askedLine, papersCounted } from "../asked";
import { slosOf, subjectList } from "../content";
import { forTenant } from "../db/tenant";
import { filterInputs } from "../progress";
import { readScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, READ_HINTS, subjectInput } from "./inputs";

// Some apps pass on only the structured result, so the rule is in both.
const COPY_RULE = "Copy each SLO line exactly, word for word. Do not shorten, merge, reword or skip one.";

const outputSchema = z.object({
  how_to_show: z.string().describe("How to show the lines to the student."),
  subjects: z.array(z.object({ subject: z.string(), level: z.string(), name: z.string() })).describe("Filled when no subject was asked for."),
  slos: z.array(
    z.object({
      slo: z.string(),
      text: z.string().describe("AKU-EB's own words when wording is official, else Slate's short version."),
      wording: z.enum(["official", "slate_short"]),
      depth_note: z.string().nullable().describe("The depth the syllabus asks for, which the short version leaves out."),
      grade: z.number(),
      topic: z.number(),
      topic_title: z.string(),
      command_word: z.string(),
      level: z.string(),
      examined: z.boolean(),
      coverage: z.enum(["full", "partial", "not_covered"]),
      practice_questions: z.number(),
      asked: z
        .object({ times: z.number(), years: z.array(z.number()) })
        .optional()
        .describe("How many times past papers asked the exam ideas of this SLO, and in which years, newest first. Absent when there is no record. A count of the past, never a prediction."),
    }),
  ),
  papers_counted: z.array(z.number()).describe("The years of the past papers the counts come from. A year not listed was not looked at."),
});

export function registerFindSlo(server: McpServer): void {
  server.registerTool(
    "find_slo",
    {
      title: "Find an SLO number",
      description:
        "Finds the number of an SLO (Student Learning Outcome) when only its idea is known, as in \"which SLO is about cracking\", or the subjects Slate has. Shows nothing on screen. " +
        "Returns a subject's SLOs as data: each command word, how much of it the approved book passages cover, how many practice questions there are, and how often past papers asked it, with the years.",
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
          return { content: [{ type: "text", text }], structuredContent: { how_to_show: COPY_RULE, subjects, slos: [], papers_counted: [] } };
        }
        const at = { subject, level: level ?? null, grade: grade ?? null };
        const { rows, papers } = await forTenant(tenant, async (c) => {
          const rows = await slosOf(c, { ...at, topic: topic ?? null });
          return { rows, papers: rows.some((r) => r.asked) ? await papersCounted(c, at) : [] };
        });
        if (rows.length === 0) return toolError(`Slate has no SLOs for that in ${subject}. Call find_slo with no arguments to see the subjects, or leave out grade and topic.`);
        const slos = rows.map((r) => ({
          slo: r.code,
          text: r.official_text ?? r.text,
          wording: r.official_text ? ("official" as const) : ("slate_short" as const),
          depth_note: r.depth_note,
          grade: r.grade,
          topic: r.topic,
          topic_title: r.topic_title,
          command_word: r.command_word,
          level: r.level,
          examined: r.examined,
          coverage: r.coverage,
          practice_questions: r.questions,
          ...(r.asked ? { asked: r.asked } : {}),
        }));
        const wordingRule = slos.some((s) => s.wording === "slate_short")
          ? `${COPY_RULE} These lines are Slate's short versions, not AKU-EB's own words: say so, and show each depth note too. If the student has attached the AKU-EB syllabus, quote the SLO from that file word for word instead.`
          : `${COPY_RULE} These lines are AKU-EB's own words.`;
        const text = `${wordingRule}\n\n${subject} SLOs (${slos.length}):\n${slos
          .map((s) => `- ${s.slo} [${s.command_word}] ${s.text}${s.wording === "slate_short" && s.depth_note ? ` Depth: ${s.depth_note}` : ""} (book coverage: ${s.coverage}${s.examined ? "" : ", not examined"}; ${s.practice_questions} questions${s.asked ? `; ${askedLine(s.asked)}` : ""})`)
          .join("\n")}${
          papers.length
            ? `\n\n"Asked" counts the questions on each SLO's exam ideas in the ${papers.join(", ")} papers, the only ones Slate has looked at. It is a count of past papers, never a prediction: don't tell the student what will come. An SLO with no count has no record, so say nothing about how often it was asked.`
            : ""
        }`;
        return { content: [{ type: "text", text }], structuredContent: { how_to_show: wordingRule, subjects: [], slos, papers_counted: papers } };
      } catch (err) {
        return databaseUnavailable("find_slo", err);
      }
    },
  );
}
