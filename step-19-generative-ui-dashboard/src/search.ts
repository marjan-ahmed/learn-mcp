import { EMBED_MODEL, TEST_EMBED_MODEL } from "./embed";

// Searching by meaning (book lessons 19.13 to 19.16). The question is embedded
// here, at call time, and compared with the vectors already stored, using
// pgvector's cosine distance (<=>). similarity = 1 - distance, so 1 means the
// same words used the same way, 0 means unrelated, negative means opposite.
//
// Three rules every search in this step keeps:
//
//   1. ONE MODEL. The query embeds the question with embeddingModel(env) and
//      then filters on embedding_model, so a passage written by another model
//      is never ranked against a question it shares no coordinates with. The
//      reason is in src/embed.ts.
//   2. ONE COMPANY. Every query says org_id = $2 and runs inside forTenant
//      (src/db/tenant.ts), which sets the company from the verified token for
//      the transaction. Row-level security is the second wall. No tool takes a
//      company as input, so no argument can point a search at anyone else.
//   3. CITE OR ABSTAIN (19.15). Below the floor for this model, return no
//      passages at all and say so: a search that answers "close enough" teaches
//      the model to quote rules that do not exist.

// Nearest passages a single answer may cite, and nearest products it may name.
// Small on purpose: a search is a summary for the model's context, not a dump.
export const MAX_PASSAGES = 3;
export const MAX_PRODUCTS = 5;

// The floor for "close enough to cite" (1 - cosine distance).
//
// One floor per embedder, because the two do not score alike. bge-m3 scores by
// meaning: when this step's policies were checked by hand, the right rule came
// back at 0.63 to 0.76. test-lexicon-v1 only counts shared words, so its
// scores run much lower and it would abstain on everything at 0.5.
//
// The test floor is MEASURED, not guessed. Scoring prompt 7's twelve questions
// with test-lexicon-v1: every answerable question put the right rule in its
// top three, and its nearest passage scored at least 0.228; both off-topic
// questions scored 0.000, and a question sharing only one incidental word with
// a passage reaches about 0.13. 0.15 sits in that gap with room on both sides,
// which is what lets CI tell a real match from a coincidence. Re-measure it the
// same way if a question or a rule changes.
//
// The real floor is MEASURED too, and it moved: prompt 7's twelve questions
// were run against real bge-m3, where 0.5 FAILED. "What is the return policy
// for digital products?" is off-topic for a company that sells no digital
// goods, but it scored 0.5451 against the returns rule about refunds, so the
// tool cited a rule instead of abstaining. Scoring all twelve questions
// against the seeded passages: every answerable question's right rule came
// back in its top rank at 0.6788 to 0.7819, and the two off-topic questions
// peaked at 0.4873 and 0.5451. 0.6 sits in that gap, (0.5451, 0.6788], with
// room on both sides. Re-measure it the same way if a question or a rule
// changes.
export const MIN_SIMILARITY: Record<string, number> = {
  [EMBED_MODEL]: 0.6,
  [TEST_EMBED_MODEL]: 0.15,
};

export function minSimilarity(model: string): number {
  // Only two models exist today. An unknown one gets the strictest floor,
  // which errs towards abstaining rather than citing numbers nobody measured.
  return MIN_SIMILARITY[model] ?? MIN_SIMILARITY[EMBED_MODEL];
}

// pgvector takes the numbers as a bracketed list: [0.1,0.2,...].
export function toVector(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

// The three nearest passages of the caller's company, nearest first, each with
// the document it belongs to so the answer can cite "discounts, line 6". The
// join brings the title; the WHERE keeps both the company and the model; the
// ORDER BY is pgvector's own distance operator, which is what an index would
// serve (prompt 8 measures that with EXPLAIN).
//
// Parameters: $1 is the COMPANY in every query this server runs, the
// convention test/query-scope.test.ts checks by reading the source - the
// vector and the model follow it.
export const SEARCH_PASSAGES_SQL = `
  SELECT d.document_id,
         d.title AS document,
         p.line,
         p.content,
         1 - (p.embedding <=> $2::vector) AS similarity
    FROM policy_passages p
    JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
   WHERE p.org_id = $1
     AND p.embedding_model = $3
   ORDER BY p.embedding <=> $2::vector
   LIMIT ${MAX_PASSAGES}
`;

// The nearest products of the caller's company that have an embedded
// description. Products carry no embedding_model column (db/neon/0010), so
// there is nothing to filter on here: `npm run embed` re-embeds every
// description with the current model, which is what keeps this side honest.
// $1 is the company again: products IS one of the business tables the source
// scanner reads, so an org_id tied to any other parameter fails the guard.
// The words of a search, for the name match: lower case, no little words, and
// a plural "s" dropped ("reams" finds "ream"). Splitting on anything that is
// not a letter or digit also drops LIKE's % and _, so a search can only ever
// be matched as plain text.
const LITTLE = new Set(["a", "an", "the", "of", "for", "and", "with", "some", "any", "our", "my"]);
export function nameWords(search: string): string[] {
  return search
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0 && !LITTLE.has(w))
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w))
    .slice(0, 8);
}

// Step 19, found in the ChatGPT eval: a company whose descriptions were never
// embedded got no products at all, so the model looked ids up with list_orders
// and get_sales_summary and opened a table and a chart nobody asked for. When
// the meaning search finds nothing, every word of the search must appear in
// the name ("A4 paper" -> "Copy Paper A4 (ream)"). $2 is a text[] of words.
export const NAME_MATCH_PRODUCTS_SQL = `
  SELECT product_id, name, COALESCE(description, '') AS description
    FROM products
   WHERE org_id = $1
     AND NOT EXISTS (SELECT 1 FROM unnest($2::text[]) AS w WHERE products.name NOT ILIKE '%' || w || '%')
   ORDER BY name
   LIMIT $3
`;

export const SEARCH_PRODUCTS_SQL = `
  SELECT product_id,
         name,
         description,
         1 - (description_embedding <=> $2::vector) AS similarity
    FROM products
   WHERE org_id = $1
     AND description_embedding IS NOT NULL
   ORDER BY description_embedding <=> $2::vector
   LIMIT $3
`;
