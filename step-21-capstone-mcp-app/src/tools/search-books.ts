import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { embed, embeddingModel, type EmbedEnv } from "../embed";
import { filterInputs } from "../progress";
import { readProfile } from "../profile";
import { readScope } from "../scope";
import { MAX_HITS, minSimilarity, nearestPassages, passagesByWords, snippet, type Hit } from "../search";
import { getTenant } from "../tenant";
import { fenced } from "../fenced";
import { UNTRUSTED_META_KEY, UNTRUSTED_NOTICE } from "../untrusted";
import { databaseUnavailable, toolError } from "./errors";
import { levelInput, READ_HINTS, subjectInput } from "./inputs";

const outputSchema = z.object({
  status: z.enum(["found", "not_covered"]),
  results: z.array(z.object({ book: z.string(), chapter: z.string(), pdf_pages: z.string(), slos: z.array(z.string()).describe("The SLOs this passage is approved for."), snippet: z.string() })).max(MAX_HITS),
});

export function registerSearchBooks(server: McpServer): void {
  server.registerTool(
    "search_books",
    {
      title: "Search the books",
      description:
        "Searches the textbooks for a question in the student's own words with no SLO number, as in \"why is ethyne used in welding\" or \"which page has cracking\". " +
        "Finds where the approved textbook passages talk about it: up to three places, each with book, chapter, PDF page, SLO numbers and a few words. " +
        "It covers the person's own part (SSC or HSSC, Part I or II) of the subject, or the one given. " +
        "Returns not_covered when no approved passage is close enough.",
      inputSchema: z.strictObject({
        subject: subjectInput,
        question: z.string().trim().min(3).max(300).describe("What to look for, as a short question or phrase."),
        level: levelInput,
        grade: filterInputs.grade.describe("9 is SSC Part I, 10 is SSC Part II, 11 is HSSC Part I, 12 is HSSC Part II. Left out, it is the part saved in the person's profile."),
      }),
      outputSchema,
      annotations: READ_HINTS,
      scopeChallenge: readScope(),
    },
    async ({ subject, question, level, grade }) => {
      const tenant = getTenant();
      const embedEnv = env as unknown as EmbedEnv;
      let vector: number[] | null = null;
      try {
        vector = (await embed(embedEnv, [question]))[0]!;
      } catch (err) {
        console.error(JSON.stringify({ event: "embed_error", tool: "search_books", message: err instanceof Error ? err.name : "error" }));
        // Not fatal: the search falls back to the question's own words.
      }
      const model = embeddingModel(embedEnv);
      let hits: Hit[] | null;
      try {
        hits = await forTenant(tenant, async (c) => {
          // A level asked for by name wins over the saved part.
          const part = grade ?? (level ? null : ((await readProfile(c, tenant))?.grade ?? null));
          const scope = { subject, level: level ?? null, grade: part };
          if (vector) return (await nearestPassages(c, scope, model, vector)).filter((h) => h.similarity >= minSimilarity(model));
          const byWords = await passagesByWords(c, scope, question);
          return byWords.hits.length || byWords.empty ? byWords.hits : null;
        });
      } catch (err) {
        return databaseUnavailable("search_books", err);
      }
      if (!hits) {
        return toolError(
          "Slate can only match exact words just now, and no approved passage has these. Try search_books with the book's own words, or find_slo and then explain_slo. " +
            "Until a tool returns a passage, say Slate couldn't check the books, and don't teach it from memory.",
        );
      }
      const results = hits.map((h) => ({
          book: h.book,
          chapter: h.chapter,
          pdf_pages: h.page_from === h.page_to ? `${h.page_from}` : `${h.page_from}-${h.page_to}`,
          slos: h.slos,
          snippet: snippet(h.text, question),
      }));
      const structuredContent = { status: results.length ? ("found" as const) : ("not_covered" as const), results };
      const text = results.length
        ? `${UNTRUSTED_NOTICE}\n\nFrom the books, not an approved exam answer. Name each book, chapter and page once, at the end. If none of these answers the question, say so, and explain it as an idea that is not in the book: start with 'Not from your book' and give no Source line.\n\n${results
            .map((r) => `--- ${r.book}, ${r.chapter}, PDF page ${r.pdf_pages}, SLO ${r.slos.join(", ")} ---\n${fenced(r.snippet)}`)
            .join("\n")}`
        : "not_covered: no approved passage for this part of the syllabus is close enough. Tell the student that, and to check their textbook. Next look for the idea in find_slo. If an SLO covers it, call explain_slo for that SLO, which has its own place for a drawing. If none does, you may explain the idea from general knowledge, and if it needs a picture call drawing_guide, then draw_visual with from_book false and slo null, then write. Start with 'Not from your book', give no Source line, and write no test, question or marks.";
      return { content: [{ type: "text", text }], structuredContent, _meta: { [UNTRUSTED_META_KEY]: ["results[].snippet"] } };
    },
  );
}
