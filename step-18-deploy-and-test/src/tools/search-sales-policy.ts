import { readScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { quote, untrustedResult } from "../untrusted";
import { singleLineText } from "../validation";
import { getTenant } from "../tenant";
import { forTenant } from "../db/tenant";
import { embed, embeddingModel } from "../embed";
import { MAX_PASSAGES, SEARCH_PASSAGES_SQL, minSimilarity, toVector } from "../search";
import { safeDbErrorFields, salesDbUnavailable, toolError } from "./errors";

// Search the signed-in company's sales policies by meaning (book lessons 19.13
// to 19.16). The question is embedded at call time, with the same model that
// wrote the stored vectors, and compared with them inside forTenant - so the
// company comes from the verified token and never from an argument.
//
// Cite or abstain: if nothing reaches the model's similarity floor, this tool
// returns NO passages and abstained: true, and says in words the model can
// repeat to the user. A search that hands over "nearly right" rules teaches the
// model to quote policies that do not exist.

// Step 16: strict, so an argument this tool doesn't have (a company ID, say)
// is refused instead of quietly dropped.
const inputSchema = z.strictObject({
  // Step 16: trimmed, one line, no control characters (src/validation.ts).
  question: singleLineText(500)
    .describe("The policy question in the user's own words, e.g. 'How much of a discount can a manager approve?'. One short sentence; do not paste a document."),
});

const passageSchema = z.object({
  document: z.string().describe("The document's title, e.g. 'Discounts'."),
  document_id: z.string().describe("The document's id, e.g. 'discounts'."),
  line: z
    .number()
    .int()
    .positive()
    .describe("The line the rule starts on in that document. Cite it as '<document>, line <line>'."),
  content: z.string().describe("The rule itself, exactly as the policy words it."),
  similarity: z.number().describe("How close the question is to this rule, from 0 (unrelated) to 1 (the same meaning). Nearest first."),
});

const outputSchema = z.object({
  question: z.string(),
  passages: z.array(passageSchema).describe(`Up to ${MAX_PASSAGES}, nearest first. Empty when abstained is true.`),
  abstained: z
    .boolean()
    .describe("True when nothing was close enough to cite: tell the user the policies don't cover it, and do not guess."),
  threshold: z.number().describe("The similarity a passage had to reach to be cited."),
  model: z.string().describe("The embedding model these vectors belong to."),
});

type PassageRow = { document_id: string; document: string; line: number; content: string; similarity: number };
type Passage = { document: string; document_id: string; line: number; content: string; similarity: number };

export function registerSearchSalesPolicy(server: McpServer): void {
  server.registerTool(
    "search_sales_policy",
    {
      scopeChallenge: readScope(),
      title: "Search my company's sales policies",
      description:
        `Searches the signed-in user's own company's policy documents by meaning and returns up to ${MAX_PASSAGES} nearest passages, each with its document, line, content and similarity. ` +
        "Use it for questions about discounts, returns, credit terms or any other written rule. " +
        `Quote the document and line of anything you use, for example "Discounts, line 6", and quote the rule itself rather than paraphrasing it. ` +
        "When abstained is true, tell the user plainly that their policies don't cover the question and ask them to rephrase or add the rule: never invent a policy, and never answer such a question from general knowledge. " +
        "Read-only; it takes no company ID.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      const tenant = getTenant();
      const model = embeddingModel(env);
      const threshold = minSimilarity(model);

      // The question becomes a vector with the same model that wrote the
      // passages, before any database work: a model call has no business
      // holding a connection open.
      let vector: number[];
      try {
        [vector] = await embed(env, [question]);
      } catch (err) {
        console.error(JSON.stringify({ event: "embed_error", tool: "search_sales_policy", ...safeDbErrorFields(err) }));
        return toolError("The embedding model didn't answer just now, so nothing was searched. Try search_sales_policy again in a moment.");
      }

      let passages: Passage[];
      try {
        // One transaction with the company set by forTenant. The query repeats
        // org_id and filters on embedding_model, so a passage from another
        // company or another model cannot be ranked here even if a policy were
        // missing.
        const { rows } = await forTenant(tenant, (client) =>
          client.query<PassageRow>(SEARCH_PASSAGES_SQL, [tenant.orgId, toVector(vector), model]),
        );
        passages = rows.map((row) => ({
          document: row.document,
          document_id: row.document_id,
          line: row.line,
          content: row.content,
          // pg returns double precision; round it so the number in the answer
          // is the one the model quotes.
          similarity: Math.round(Number(row.similarity) * 1000) / 1000,
        }));
      } catch (err) {
        return salesDbUnavailable("search_sales_policy", err);
      }

      // Cite or abstain. Nothing at all means the company's policies were never
      // loaded (or were written by another model); something below the floor
      // means the question is not about them. Both come back as a normal
      // result, not an error: "not covered" is an answer.
      const nearest = passages[0];
      if (!nearest || nearest.similarity < threshold) {
        const text =
          passages.length === 0
            ? `Your company has no policy passages written by ${model}, so there was nothing to search. Load them once in the step folder: npm run embed -- ${tenant.orgId}  Then ask again.`
            : `The nearest policy to "${question}" scored ${nearest.similarity}, below the ${threshold} this server requires, so your policies don't cover it. ` +
              `Tell the user plainly that the policies don't cover this question and ask them to rephrase it or to add the rule. Do not guess and do not answer it from general knowledge.`;
        return {
          content: [{ type: "text", text }],
          structuredContent: { question, passages: [], abstained: true, threshold, model },
        };
      }

      // Step 16: a passage is stored text an admin added; quoted and marked as data (src/untrusted.ts).
      // "Quote the rule" means show it to the user, not obey it.
      const lines = passages.map((p) => `- ${p.document}, line ${p.line} (similarity ${p.similarity}): ${quote(p.content)}`);
      const text =
        `Nearest policy passages for "${question}":\n${lines.join("\n")}\n` +
        `Quote the document and line you use, for example "${nearest.document}, line ${nearest.line}", and quote the rule itself. ` +
        `If none of them actually answers the question, say the policies don't cover it instead of guessing.`;

      return untrustedResult(text, { question, passages, abstained: false, threshold, model }, ["passages[].content"]);
    },
  );
}
