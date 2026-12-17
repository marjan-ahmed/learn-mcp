import { readScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { quote, untrustedResult } from "../untrusted";
import { singleLineText } from "../validation";
import { getTenant } from "../tenant";
import { forTenant } from "../db/tenant";
import { embed, embeddingModel } from "../embed";
import { MAX_PRODUCTS, SEARCH_PRODUCTS_SQL, toVector } from "../search";
import { safeDbErrorFields, salesDbUnavailable, toolError } from "./errors";

// Search the signed-in company's product descriptions by meaning (book lessons
// 19.13 and 19.14). Same three rules as search_sales_policy: the search is
// embedded with the current model, the rows come from inside forTenant with the
// company set, and no argument can name a company.
//
// Unlike the policy search this one never abstains: "nearest products" is a
// useful answer even when nothing is very close, and every row carries its
// similarity so the model can see how much to trust it. It does refuse to name
// a product that has no embedded description, because there would be nothing
// to compare the search with.

// The field is called `search`, not `query`: test/annotations.test.ts refuses
// any input whose name looks like SQL, because a field a model fills with
// "query" is how a server ends up with an injection hole.
// Step 16: strict, so an argument this tool doesn't have (a company ID, say)
// is refused instead of quietly dropped.
const inputSchema = z.strictObject({
  // Step 16: trimmed, one line, no control characters (src/validation.ts).
  search: singleLineText(300)
    .describe("What to find, in plain words: 'wireless barcode scanner', 'something for a cold store'. Describe it, do not give an id."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_PRODUCTS)
    .default(5)
    .describe(`How many products to return, 1 to ${MAX_PRODUCTS}, nearest first.`),
});

const productSchema = z.object({
  product_id: z.number().int().positive().describe("The product's id. Pass it to list_orders to see its orders."),
  name: z.string(),
  description: z.string().describe("The description the search matched on. Quote it when you rely on it."),
  similarity: z.number().describe("How close the search is to this product's description, from 0 (unrelated) to 1 (the same meaning). Nearest first."),
});

const outputSchema = z.object({
  search: z.string(),
  products: z.array(productSchema).describe(`Up to ${MAX_PRODUCTS} of your company's products, nearest first. Empty when none have a matching description.`),
  model: z.string().describe("The embedding model these vectors belong to."),
});

export function registerFindProducts(server: McpServer): void {
  server.registerTool(
    "find_products",
    {
      scopeChallenge: readScope(),
      title: "Find my company's products by meaning",
      description:
        `Searches the signed-in user's own company's product descriptions by meaning and returns up to ${MAX_PRODUCTS} nearest products, each with its id, name, description and similarity. ` +
        "Use it when the user describes what they want ('something for counting stock in a warehouse') rather than naming a product; use list_orders to see orders for a product id. " +
        "Quote the description of any product you recommend and pass its product_id to list_orders. " +
        "If the list is empty, say that no product matches and suggest a different description; never invent a product that is not in the list. " +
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
    async ({ search, limit }) => {
      const tenant = getTenant();
      const model = embeddingModel(env);

      let vector: number[];
      try {
        [vector] = await embed(env, [search]);
      } catch (err) {
        console.error(JSON.stringify({ event: "embed_error", tool: "find_products", ...safeDbErrorFields(err) }));
        return toolError("The embedding model didn't answer just now, so nothing was searched. Try find_products again in a moment.");
      }

      let products: { product_id: number; name: string; description: string; similarity: number }[];
      try {
        const { rows } = await forTenant(tenant, (client) =>
          client.query<{ product_id: number; name: string; description: string; similarity: number }>(SEARCH_PRODUCTS_SQL, [
            tenant.orgId,
            toVector(vector),
            limit,
          ]),
        );
        products = rows.map((row) => ({
          product_id: row.product_id,
          name: row.name,
          description: row.description,
          similarity: Math.round(Number(row.similarity) * 1000) / 1000,
        }));
      } catch (err) {
        return salesDbUnavailable("find_products", err);
      }

      if (products.length === 0) {
        // Either the company has no products, or none has an embedded
        // description to compare with. Both are a setup step away from working.
        return {
          content: [
            {
              type: "text",
              text: `No product of yours could be matched to "${search}": your company has no embedded product descriptions. Load them once in the step folder: npm run embed -- ${tenant.orgId}  Then ask again, or ask for the products by name with list_orders.`,
            },
          ],
          structuredContent: { search, products: [], model },
        };
      }

      // Step 16: names and descriptions are stored text, quoted and marked as data (src/untrusted.ts).
      const lines = products.map((p) => `- ${quote(p.name)} (id ${p.product_id}, similarity ${p.similarity}): ${quote(p.description)}`);
      const text =
        `Nearest products of your company to "${search}":\n${lines.join("\n")}\n` +
        `Quote the description of any product you recommend and pass its id to list_orders. If none of them fits, say so and ask for a different description rather than inventing a product.`;

      return untrustedResult(text, { search, products, model }, ["products[].name", "products[].description"]);
    },
  );
}
