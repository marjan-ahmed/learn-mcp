// `npm run embed`: turn the policy files in policies/ into vectors and load
// them for a company (prompt 4). The same script also embeds that company's
// product descriptions, so find_products (prompt 5) has something to search.
//
//   npm run embed -- blue-harbor=<orgId> kestrel=<orgId>
//   EMBEDDER=test npm run embed -- kestrel=<orgId>    # no network, no token
//   DATABASE_URL=... npm run embed -- blue-harbor=<orgId>   # another branch
//
// A set is a folder under policies/ (blue-harbor, kestrel, ...). Each .md file
// in it is one document: its first `# ` line is the title, its filename is the
// document id, and every numbered line is one passage (src/policies.ts), with
// the line it started on kept for the citation.
//
// An orgId is your company's Better Auth organization id, which lives in D1.
// Sign in to this step's server once (a personal company is created for you),
// then find it with (use --local for `npm run dev`, --remote for the deployed
// Worker):
//   npx wrangler d1 execute learn-mcp-step-10-auth --remote --command
//     "SELECT o.id, o.name, u.email FROM organization o
//      JOIN member m ON m.organizationId = o.id JOIN user u ON u.id = m.userId"
//
// Running it again REPLACES the listed documents for that company (the old
// passages are deleted in the same transaction), and leaves any document the
// company added through add_policy_document alone.
//
// WHICH DATABASE, WHICH ROLE. Like the other scripts, it connects as the owner
// from .env.migrations. Row-level security (db/neon/0007) would show that role
// everything anyway, so every statement still sets the company itself, once per
// company, inside its own transaction: the script stays correct the day the
// owner loses BYPASSRLS, and never relies on bypassing the policies.
//
// THE TOKEN. Workers AI is called over the REST API, because a Node script has
// no Worker binding. The token lives in .env.embeddings (git-ignored, like
// .env and .env.migrations) under the name WORKERS_AI_API_TOKEN - deliberately
// NOT CLOUDFLARE_API_TOKEN, which Wrangler looks for when it deploys and must
// not pick up from this file. Nothing here is exported into the environment,
// so no other process sees it either. See .env.example.
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { EMBED_MODEL, checkVectors, embeddingModel, testEmbed } from "../src/embed.ts";
import { documentIdFromFilename, splitIntoRules, type Rule } from "../src/policies.ts";

// pgvector wants the numbers as a bracketed list: [0.1,0.2,...].
//
// The same formatter lives in src/search.ts, but it cannot be imported from
// here: this script runs under plain `node`, which needs an explicit .ts
// extension on every import, and src/search.ts reaches ./embed without one.
// Two lines of duplication is the cheaper fix; the alternative is an
// allowImportingTsExtensions flag applied to the whole project.
function toVector(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

const USAGE = `Usage:
  npm run embed -- <policy folder>=<orgId> [<folder>=<orgId> ...]

Example, both companies with the real model:
  npm run embed -- blue-harbor=org_xxxx kestrel=org_yyyy

One company, or no token yet (deterministic test embedder, no network):
  EMBEDDER=test npm run embed -- kestrel=org_yyyy

Another branch (e.g. step-10, the production one):
  DATABASE_URL=... npm run embed -- blue-harbor=org_xxxx`;

// npm passes plain arguments through but swallows anything that looks like
// `--flag`, so the sets are positional and the embedder comes from EMBEDDER -
// the same way DATABASE_URL selects the database for the other scripts.
const EMBEDDER_ENV = "EMBEDDER";

const TOKEN_FILE = ".env.embeddings";
const POLICIES_DIR = "policies";

// Better Auth organization ids: short strings of letters, digits, "_" and "-".
const ORG_ID = /^[A-Za-z0-9_-]{1,100}$/;
const SET_NAME = /^[a-z0-9-]{1,60}$/;

type Options = {
  sets: Array<{ folder: string; orgId: string }>;
  embedder: "workers-ai" | "test";
};

type LoadedDocument = { documentId: string; title: string; rules: Rule[] };
type EmbedTexts = (texts: string[]) => Promise<number[][]>;

function parseArgs(argv: string[]): Options {
  const sets: Options["sets"] = [];

  for (const value of argv) {
    const eq = value.indexOf("=");
    const folder = value.slice(0, eq);
    const orgId = value.slice(eq + 1);
    if (eq < 1 || !SET_NAME.test(folder) || !ORG_ID.test(orgId)) {
      console.error(`Each argument is <policy folder>=<orgId>, got: ${value}\n\n${USAGE}`);
      process.exit(1);
    }
    sets.push({ folder, orgId });
  }

  if (sets.length === 0) {
    console.error(`At least one <policy folder>=<orgId> is required.\n\n${USAGE}`);
    process.exit(1);
  }

  const chosen = process.env[EMBEDDER_ENV];
  if (chosen !== undefined && chosen !== "workers-ai" && chosen !== "test") {
    console.error(`${EMBEDDER_ENV} must be "workers-ai" or "test", got: ${chosen}`);
    process.exit(1);
  }
  return { sets, embedder: chosen === "test" ? "test" : "workers-ai" };
}

/** Reads one policy folder: every .md file is one document. */
async function loadSet(folder: string): Promise<LoadedDocument[]> {
  const dir = join(POLICIES_DIR, folder);
  if (!existsSync(dir)) {
    const available = existsSync(POLICIES_DIR)
      ? (await readdir(POLICIES_DIR, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .sort()
          .join(", ")
      : "(none)";
    throw new Error(`No policy folder ${dir}. Available sets: ${available}`);
  }

  const files = (await readdir(dir)).filter((file) => file.endsWith(".md")).sort();
  if (files.length === 0) throw new Error(`${dir} contains no .md files.`);

  const documents: LoadedDocument[] = [];
  for (const file of files) {
    const documentId = documentIdFromFilename(file);
    const { title, rules } = splitIntoRules(await readFile(join(dir, file), "utf8"));
    if (rules.length === 0) throw new Error(`${join(dir, file)} has no numbered rules, so it would produce no passages.`);
    documents.push({ documentId, title: title ?? documentId, rules });
  }
  return documents;
}

/** The REST call a Node script makes instead of using the AI binding. */
function restEmbedder(token: string, accountId: string): EmbedTexts {
  return async (texts) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBED_MODEL}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: texts }),
    });
    const body = (await response.json().catch(() => null)) as { result?: unknown; errors?: unknown } | null;
    if (!response.ok) {
      throw new Error(`Workers AI answered HTTP ${response.status}: ${JSON.stringify(body)?.slice(0, 300) ?? "(no body)"}`);
    }
    // The REST reply wraps the model's own output in `result`.
    return checkVectors(EMBED_MODEL, texts, body?.result);
  };
}

/** Token and account from .env.embeddings (or the shell), read only here. */
function restCredentials(): { token: string; accountId: string } {
  const file = existsSync(TOKEN_FILE) ? parseEnv(readFileSync(TOKEN_FILE, "utf8")) : {};
  const token = process.env.WORKERS_AI_API_TOKEN ?? file.WORKERS_AI_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? file.CLOUDFLARE_ACCOUNT_ID;

  if (!token || !accountId) {
    console.error(
      [
        `The workers-ai embedder needs a token, and ${TOKEN_FILE} ${token ? "has no account id" : "does not exist (or has no WORKERS_AI_API_TOKEN)"}.`,
        "",
        `Create ${TOKEN_FILE} next to this step's .env file (it is git-ignored) with:`,
        "  WORKERS_AI_API_TOKEN=<an API token with Workers AI permissions>",
        "  CLOUDFLARE_ACCOUNT_ID=<your account id, from wrangler whoami>",
        "",
        "Or run without a token at all:  EMBEDDER=test npm run embed -- <folder>=<orgId>",
      ].join("\n"),
    );
    process.exit(1);
  }
  return { token, accountId };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set. Put the owner's connection string for your dev branch in .env.migrations (see .env.example).");
    process.exit(1);
  }

  const model = embeddingModel({ EMBEDDER: options.embedder });
  const embedTexts: EmbedTexts =
    options.embedder === "test" ? testEmbed : (() => { const { token, accountId } = restCredentials(); return restEmbedder(token, accountId); })();

  console.log(`Embedding with ${model}${options.embedder === "test" ? " (test embedder: no network, not for measuring retrieval)" : " (Workers AI)"}`);

  const client = new pg.Client({ connectionString: url });
  client.on("error", (err) => console.error("connection error:", err.message));
  await client.connect();
  // Local to this transaction: gone at COMMIT/ROLLBACK, so it cannot follow the
  // pooled connection to the next request (the rule in db/neon/0007).
  const setCompany = (orgId: string) => client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

  try {
    for (const { folder, orgId } of options.sets) {
      const documents = await loadSet(folder);
      const ruleCount = documents.reduce((sum, document) => sum + document.rules.length, 0);

      // 1. Embed every rule of this company's set in one call, BEFORE opening
      //    a transaction: a network round trip has no business holding a
      //    database connection.
      const texts = documents.flatMap((document) => document.rules.map((rule) => rule.content));
      const vectors = await embedTexts(texts);
      console.log(`${folder} -> ${orgId}: ${documents.length} document(s), ${ruleCount} passage(s)`);

      // 2. Write them: upsert the document, drop its old passages, insert the
      //    new ones - all or nothing, so a company never has a document row
      //    without its passages.
      await client.query("BEGIN");
      try {
        await setCompany(orgId);
        let vectorIndex = 0;
        for (const document of documents) {
          await client.query(
            `INSERT INTO policy_documents (org_id, document_id, title, updated_at)
             VALUES ($1, $2, $3, now())
             ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
            [orgId, document.documentId, document.title],
          );
          await client.query(`DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`, [orgId, document.documentId]);
          for (const rule of document.rules) {
            await client.query(
              `INSERT INTO policy_passages (org_id, document_id, line, content, embedding_model, embedding)
               VALUES ($1, $2, $3, $4, $5, $6::vector(1024))`,
              [orgId, document.documentId, rule.line, rule.content, model, toVector(vectors[vectorIndex++])],
            );
          }
          console.log(`   ${document.documentId}: ${document.rules.length} passage(s), ${document.rules[0].line}-${document.rules[document.rules.length - 1].line}`);
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Loading ${folder} failed, so nothing was written for ${orgId}: ${(err as Error).message}`);
      }

      // 3. The company's product descriptions, so find_products has vectors to
      //    compare against. One call for the whole company.
      const products = (
        await client.query<{ product_id: number; description: string }>(
          `SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id`,
          [orgId],
        )
      ).rows;
      if (products.length === 0) {
        console.log("   products: none with a description, nothing to embed");
        continue;
      }
      const productVectors = await embedTexts(products.map((product) => product.description));
      await client.query("BEGIN");
      try {
        await setCompany(orgId);
        for (const [i, product] of products.entries()) {
          await client.query(`UPDATE products SET description_embedding = $3::vector(1024) WHERE org_id = $1 AND product_id = $2`, [
            orgId,
            product.product_id,
            toVector(productVectors[i]),
          ]);
        }
        await client.query("COMMIT");
        console.log(`   products: ${products.length} description(s) embedded`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Embedding products for ${orgId} failed, so nothing was written: ${(err as Error).message}`);
      }
    }
    console.log("Done.");
  } finally {
    await client.end();
  }
}

// Importing this file (a test that wants splitIntoRules, say) must not run it:
// the guard below is false then.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
