import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { askedLine } from "../asked";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { answerRule, findSlo, packetStatus, packetText, wantsDrawing, type PacketRow } from "../packet";
import { readProfile } from "../profile";
import { filterInputs, LEVELS } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { SLO_CARD_URI } from "../ui/widgets";
import { UNTRUSTED_META_KEY } from "../untrusted";
import { guideFor } from "./drawing-guide";
import { databaseUnavailable, toolError } from "./errors";

// One database read and no search or AI call: the packet was built offline from
// passages that were approved for this SLO, so nothing else can reach the answer.

const inputSchema = z.strictObject({
  subject: filterInputs.subject.unwrap().describe("The subject's short name in lower case, such as chemistry."),
  slo: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9.-]{1,20}$/, "Use the SLO number as printed, such as 11.2.3.")
    .describe("The SLO number in the syllabus, such as 11.2.3."),
  level: z.enum(LEVELS).optional().describe("ssc (SSC Parts I and II) or hssc (HSSC Parts I and II). Needed only when both have this number."),
  marks: z.number().int().min(1).max(10).optional().describe("The marks of the question being prepared for, which sizes the answer."),
});

const outputSchema = z.object({
  status: z.enum(["full", "partial", "not_covered"]).describe("How much of the SLO the approved passages teach."),
  slo: z.object({
    code: z.string(),
    text: z.string().describe("Slate's short version of the SLO, or AKU-EB's own words when wording is official."),
    wording: z.enum(["official", "slate_short"]).describe("official: AKU-EB's own words, to be shown exactly. slate_short: Slate's summary, never to be presented as the board's wording."),
    level: z.string().describe("The cognitive level: remember, understand, apply, analyse or evaluate."),
    command_word: z.string(),
    command_word_rule: z.string().describe("What an answer to this command word has to do."),
    depth_note: z.string().nullable().describe("How far the syllabus goes."),
    examined: z.boolean().describe("False when the SLO is not in the board paper."),
  }),
  passages: z
    .array(
      z.object({
        book: z.string(),
        chapter: z.string(),
        pdf_pages: z.string().describe("Page numbers in the book's PDF file. The printed page numbers can differ."),
        text: z.string(),
      }),
    )
    .describe("The book passages, in order of use."),
  structures: z
    .array(z.object({ name: z.string(), smiles: z.string(), note: z.string().nullable() }))
    .describe("Molecules that illustrate the SLO, as SMILES. Slate's own examples, not from the books."),
  known_errors: z.array(z.string()).describe("Mistakes found in the books on these pages."),
  nearest_source: z
    .object({ title: z.string(), publisher: z.string(), kind: z.enum(["book", "website"]), pdf_pages: z.string().nullable().describe("Pages that may help, when known. They are not approved.") })
    .nullable()
    .describe("Filled only for not_covered: the first source AKU-EB lists for this part of the syllabus."),
  asked: z
    .object({
      times: z.number().describe("Printed questions or parts, once each, across all the papers counted."),
      years: z.array(z.number()).describe("The years it came, newest first."),
      paper1: z.number().describe("How many were MCQs in Paper I."),
      paper2: z.number().describe("How many were written questions or their parts in Paper II."),
      papers: z.number().describe("How many past papers were counted for this subject and class."),
      line: z.string().describe("The count as the student reads it, the same words on every card."),
    })
    .nullable()
    .describe("How often past papers asked the exam ideas of this SLO: in how many of the papers counted, which years, and how often in Paper I and Paper II. Null when there is no record. A count of the past, never a prediction."),
  practice_questions: z.array(z.string()).describe("The kinds of practice question Slate has for this SLO, with how many. Empty when it has none."),
  opened_at: z.iso.datetime().nullable().describe("For the card: when it opened, if a drawing is on its way. Null when none is needed."),
  answer_rule: z.string(),
});

export function registerExplainSlo(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "explain_slo",
    {
      title: "Explain an SLO",
      description:
        "Explains one SLO (Student Learning Outcome) by its number, as in \"explain SLO 12.1.2\", \"teach me 11.2.3\" or \"help me revise this SLO\". " +
        "Shows its command word, its depth, drawings of the structures it covers, and the textbook passages approved for it, with book, chapter and page. An SLO with no approved passage comes back as not_covered, with the nearest source AKU-EB lists.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: SLO_CARD_URI } },
    },
    async ({ subject, slo, level, marks }) => {
      let rows: PacketRow[];
      let skipped = false;
      try {
        const tenant = getTenant();
        rows = await forTenant(tenant, async (client) => {
          skipped = (await readProfile(client, tenant))?.skip_topic_test ?? false;
          return findSlo(client, subject, slo, level ?? null);
        });
      } catch (err) {
        return databaseUnavailable("explain_slo", err);
      }
      const row = rows[0];
      if (!row) return toolError(`Slate has no SLO ${slo} in ${subject}${level ? ` (${level})` : ""}. Check the number against the syllabus.`);
      if (rows.length > 1) return toolError(`Both SSC and HSSC ${subject} have an SLO ${slo}. Send level as ssc or hssc.`);

      const passages = (row.body?.passages ?? []).map((p) => ({ book: p.citation.book, chapter: p.citation.chapter, pdf_pages: p.citation.pages, text: p.text }));
      const status = packetStatus(row);
      const structuredContent = {
        status,
        slo: {
          code: row.code,
          text: row.official_text ?? row.text,
          wording: row.official_text ? ("official" as const) : ("slate_short" as const),
          level: row.level,
          command_word: row.command_word,
          command_word_rule: row.rule ?? "",
          depth_note: row.depth_note,
          examined: row.examined,
        },
        passages,
        structures: row.structures,
        known_errors: row.errors,
        nearest_source: status === "not_covered" ? row.nearest : null,
        asked: row.asked && { ...row.asked, line: askedLine(row.asked).replace(/^c/, "C") },
        practice_questions: row.questions,
        opened_at: wantsDrawing(row) ? new Date().toISOString() : null,
        answer_rule: answerRule(row, skipped),
      };
      const text = packetText(row, marks, skipped);
      // The guide comes last, so it can't push the passages out of a shortened answer.
      const content = [{ type: "text" as const, text }, ...(wantsDrawing(row) ? [{ type: "text" as const, text: guideFor(row.text) }] : [])];
      return { content, structuredContent, _meta: { [UNTRUSTED_META_KEY]: ["passages[].text"] } };
    },
  );
  scopeAppTool(tool, readScope());
}
