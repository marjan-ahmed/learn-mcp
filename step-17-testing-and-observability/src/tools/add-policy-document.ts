import { writeScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { multiLineText } from "../validation";
import { confirm, confirmationInputs } from "../confirm";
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

// Step 16: strict, so an argument this tool doesn't have (a company ID, say)
// is refused instead of quietly dropped.
const inputSchema = z.strictObject({
  filename: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9_-]+\.md$/)
    .describe("The document's filename, e.g. 'returns.md'. Lowercase, digits, underscore, hyphen only. Must end with .md"),
  // Step 16: Markdown, so newlines are fine, but no other control characters (src/validation.ts).
  content: multiLineText(MAX_DOCUMENT_CHARS)
    .describe("The full Markdown document. Its first `# ` line becomes the title; every numbered line (1. ... or 2) ...) becomes one passage with its line number kept for citations."),
  // Step 16: the two-call confirmation for clients without elicitation (src/confirm.ts).
  ...confirmationInputs,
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
      scopeChallenge: writeScope(),
      title: "Add or replace a sales policy document",
      description:
        `Adds or replaces one of the signed-in company's policy documents. The document is split into one passage per rule (each numbered line like "1. ..."), each passage is embedded with the current model, and the whole document replaces any previous version in one transaction. ` +
        `Admin only. ` +
        `The filename (e.g. "returns.md") becomes the document_id; the first "# " heading becomes the title. ` +
        `Max ${MAX_DOCUMENT_CHARS} characters, max ${MAX_RULES} rules. ` +
        `Replacing a document that already exists deletes its old passages, so the admin must confirm by typing the document_id: that first call changes nothing and asks them (a form, or a confirmation_token to send back with confirm_text). A new document needs no confirmation. ` +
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
    async ({ filename, content, confirmation_token, confirm_text }, ctx) => {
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

      // Step 16: replacing an existing document deletes its passages, so the
      // admin confirms first. A brand-new document goes straight through.
      let existing: { title: string; passages: number } | undefined;
      try {
        existing = await forTenant(tenant, async (client) => {
          const found = await client.query<{ title: string; passages: number }>(
            `SELECT d.title, (SELECT count(*)::int FROM policy_passages p WHERE p.org_id = d.org_id AND p.document_id = d.document_id) AS passages
             FROM policy_documents d WHERE d.org_id = $1 AND d.document_id = $2`,
            [tenant.orgId, documentId],
          );
          return found.rows[0];
        });
      } catch (err) {
        return salesDbUnavailable("add_policy_document", err);
      }
      if (existing) {
        const confirmed = await confirm(
          ctx,
          {
            tool: "add_policy_document",
            args: { filename, content },
            word: documentId,
            action: `This replaces your policy document "${existing.title}" (${documentId}): its ${existing.passages} current passage(s) are deleted and ${rules.length} new one(s) are written from the new text.`,
          },
          { confirmation_token, confirm_text },
        );
        if (!confirmed.ok) return confirmed.result;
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
          // forTenant already runs this in one transaction with the company set,
          // so the document and its passages save together or not at all. No
          // BEGIN/COMMIT here: a second one would end forTenant's transaction early
          // (ARCHITECTURE.md R1a).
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