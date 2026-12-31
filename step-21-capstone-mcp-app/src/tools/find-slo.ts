import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { askedLine, papersCounted } from "../asked";
import { slosAbout, slosOf, subjectList } from "../content";
import { forTenant } from "../db/tenant";
import { filterInputs } from "../progress";
import { readScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, READ_HINTS, subjectInput } from "./inputs";

// Some apps pass on only the structured result, so the rule is in both.
const COPY_RULE = "Copy each SLO line exactly, word for word. Do not shorten, merge, reword or skip one.";

// Enough to pick from. The rest are counted, never dropped in silence.
const MAX_FOUND = 10;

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
        .object({ times: z.number(), years: z.array(z.number()), paper1: z.number(), paper2: z.number(), papers: z.number() })
        .optional()
        .describe("How often past papers asked the exam ideas of this SLO: the years (newest first), how many printed questions or parts in all, how many in Paper I and Paper II, and how many papers were counted. Absent when there is no record. A count of the past, never a prediction."),
    }),
  ),
  idea_found: z.boolean().nullable().describe("True when slos holds the matches for the idea, best first. False when no SLO has its words, so slos holds them all. Null when no idea was given."),
  not_shown: z.number().describe("SLOs with fewer of the idea's words, or none, that are not in slos."),
  papers_counted: z.array(z.number()).describe("The years of the past papers the counts come from. A year not listed was not looked at."),
});

export function registerFindSlo(server: McpServer): void {
  server.registerTool(
    "find_slo",
    {
      title: "Find an SLO number",
      description:
        "Finds the number of an SLO (Student Learning Outcome) when only its idea is known, as in \"which SLO is about cracking\", or the subjects Slate has. Shows nothing on screen. " +
        "Returns the SLOs whose words fit the idea, best match first, or all of a subject's SLOs without one: each command word, how much of it the approved book passages cover, how many practice questions there are, and how often past papers asked it, with the years.",
      inputSchema: z.strictObject({
        subject: subjectInput.optional(),
        idea: z.string().trim().min(2).max(200).optional().describe("The idea to look for, in a few key words, such as cracking or rate of reaction. Needs a subject."),
        level: levelInput, grade: filterInputs.grade, topic: filterInputs.topic,
      }),
      outputSchema,
      annotations: READ_HINTS,
      scopeChallenge: readScope(),
    },
    async ({ subject, idea, level, grade, topic }) => {
      const tenant = getTenant();
      try {
        if (!subject) {
          const subjects = await forTenant(tenant, subjectList);
          const text = subjects.length ? `${idea ? `Nothing was searched: name the subject to look for "${idea}" in.\n` : ""}Subjects:\n${subjects.map((s) => `- ${s.subject} (${s.level}): ${s.name}`).join("\n")}` : "No subject is loaded yet.";
          return { content: [{ type: "text", text }], structuredContent: { how_to_show: COPY_RULE, subjects, slos: [], idea_found: null, not_shown: 0, papers_counted: [] } };
        }
        const at = { subject, level: level ?? null, grade: grade ?? null };
        const { rows: all, best, papers } = await forTenant(tenant, async (c) => {
          const rows = await slosOf(c, { ...at, topic: topic ?? null });
          const best = idea && rows.length ? await slosAbout(c, rows.map((r) => r.slo_id), idea) : [];
          return { rows, best, papers: rows.some((r) => r.asked) ? await papersCounted(c, at) : [] };
        });
        if (all.length === 0) return toolError(`Slate has no SLOs for that in ${subject}. Call find_slo with no arguments to see the subjects, or leave out grade and topic.`);
        // No match isn't proof the idea is missing: the SLO may word it another way,
        // so the whole list comes back for the assistant to look through.
        const found = best.length > 0;
        const rows = found ? best.slice(0, MAX_FOUND).map((id) => all.find((r) => r.slo_id === id)!) : all;
        const notShown = all.length - rows.length;
        const match = !idea
          ? ""
          : found
            ? `Best matches for "${idea}", by its words. ${notShown} other SLOs are not shown. If none of these is the idea, call find_slo again without idea to see them all.\n\n`
            : `No SLO here has the words "${idea}". It may be worded another way, so look through them all before you say it isn't there.\n\n`;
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
        const text = `${match}${wordingRule}\n\n${subject} SLOs (${slos.length}):\n${slos
          .map((s) => `- ${s.slo} [${s.command_word}] ${s.text}${s.wording === "slate_short" && s.depth_note ? ` Depth: ${s.depth_note}` : ""} (book coverage: ${s.coverage}${s.examined ? "" : ", not examined"}; ${s.practice_questions} questions${s.asked ? `; ${askedLine(s.asked)}` : ""})`)
          .join("\n")}${
          papers.length
            ? `\n\nEach count says in how many of the ${papers.length} past papers Slate has (${papers.join(", ")}) the SLO's exam ideas came, and how often in Paper I and Paper II. Use those words: a count of questions is not a count of papers. It is a count of past papers, never a prediction: don't tell the student what will come. An SLO with no count has no record, so say nothing about how often it was asked.`
            : ""
        }`;
        return { content: [{ type: "text", text }], structuredContent: { how_to_show: wordingRule, subjects: [], slos, idea_found: idea ? found : null, not_shown: notShown, papers_counted: papers } };
      } catch (err) {
        return databaseUnavailable("find_slo", err);
      }
    },
  );
}
