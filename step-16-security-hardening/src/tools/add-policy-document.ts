import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { getTenant } from "../tenant";
import { forTenant } from "../db/tenant";
import { embed, embeddingModel, EMBED_DIMENSIONS } from "../embed";
import { splitIntoRules, documentIdFromFilename, type SplitDocument } from "../policies";
import { toVector } from "../search";
import { requireAdmin } from "./require-admin";
import { safeDbErrorFields, salesDbUnavailable, toolError } from "./errors";
import { writeLimit } from "./write-limit";

const MAX_DOCUMENT_CHARS = 50_000;
const MAX_RULES = 200;

const inputSchema = z.object({
  filename: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9_-]+\.md$/)
    .describe("The document's filename, e.g. 'returns.md'. Lowercase, digits, underscore, hyphen only. Must end with .md"),
  content: z
    .string()
    .min(1)
    .max(MAX_DOCUMENT_CHARS)
    .describe("The full Markdown document. Its first `# ` line becomes the title; every numbered line (1. ... or 2) ...) becomes one passage with its line number kept for citations."),
});

const outputSchema = z.object({
  document_id: z.string().describe("The document id (the filename without .md)."),
  title: z.string().describe("The document's title, from its first # heading."),
  passages: z.number().int().positive().describe("How many rule passages were created."),
  model: z.string().describe("The embedding model used for the new vectors."),
});

export function registerAddPolicyDocument(server: McpServer): void {
  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a sales policy document",
      description:
        `Adds or replaces one of the signed-in company's policy documents. The document is split into one passage per rule (each numbered line like "1. ..."), each passage is embedded with the current model, and the whole document replaces any previous version in one transaction. ` +
        `Admin only. ` +
        `The filename (e.g. "returns.md") becomes the document_id; the first "# " heading becomes the title. ` +
        `Max ${MAX_DOCUMENT_CHARS} characters, max ${MAX_RULES} rules. ` +
        `Read the document back with search_sales_policy to verify it was loaded.`,
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ filename, content }) => {
      const limited = await writeLimit("add_policy_document");
      if (limited) return limited;
      const tenant = getTenant();

      const adminError = requireAdmin(tenant, "add or replace a policy document");
      if (adminError) return adminError;

      const documentId = documentIdFromFilename(filename);
      const { title, rules } = splitIntoRules(content);

      if (rules.length === 0) {
        return toolError("The document has no numbered rules (lines starting with '1. ', '2) ', etc.). Every rule becomes one passage; without rules there is nothing to search.");
      }
      if (rules.length > MAX_RULES) {
        return toolError(`The document has ${rules.length} rules, which exceeds the limit of ${MAX_RULES}. Split it into multiple documents.`);
      }

      const model = embeddingModel(env);

      let vectors: number[][];
      try {
        vectors = await embed(env, rules.map((rule) => rule.content));
      } catch (err) {
        console.error(JSON.stringify({ event: "embed_error", tool: "add_policy_document", documentId, ...safeDbErrorFields(err) }));
        return toolError("The embedding model didn't answer just now, so nothing was written. Try add_policy_document again in a moment.");
      }

      try {
        await forTenant(tenant, async (client) => {
          await client.query("BEGIN");
          try {
            await client.query(
              `INSERT INTO policy_documents (org_id, document_id, title, updated_at)
               VALUES ($1, $2, $3, now())
               ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
              [tenant.orgId, documentId, title ?? documentId],
            );

            await client.query(`DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`, [tenant.orgId, documentId]);

            for (const [index, rule] of rules.entries()) {
              await client.query(
                `INSERT INTO policy_passages (org_id, document_id, line, content, embedding_model, embedding)
                 VALUES ($1, $2, $3, $4, $5, $6::vector(1024))`,
                [tenant.orgId, documentId, rule.line, rule.content, model, toVector(vectors[index])],
              );
            }

            await client.query("COMMIT");
          } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
          }
        });
      } catch (err) {
        return salesDbUnavailable("add_policy_document", err);
      }

      const text =
        `Added policy document "${title ?? documentId}" (${documentId}) with ${rules.length} passage(s) for your company. ` +
        `Each rule was embedded with ${model}. ` +
        `Use search_sales_policy to verify it can be found.`;

      return {
        content: [{ type: "text", text }],
        structuredContent: { document_id: documentId, title: title ?? documentId, passages: rules.length, model },
      };
    },
  );
}