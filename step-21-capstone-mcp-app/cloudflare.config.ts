import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's configuration, for the Cloudflare CLI (cf). Build settings that
// the Worker and the tests share are in vite.shared.ts.
//
// The Workers are named after the product, not the step, at the owner's request.
// The sign-in database keeps its old name, because D1 can't rename one.
//
// One Worker per stage, each with its own sign-in database, Neon branch and
// secrets, so nothing tried in staging can reach a real student's records.
//   production   slate          npm run deploy:production
//   staging      slate-staging  npm run deploy:staging
//   development  local only (npm run dev), on the Neon dev branch
//
// Staging is NOT READY: an id that starts with TODO does not exist yet, and a
// build for that stage stops with its name (RELEASE-CHECKLIST.md, section 0).
const production = {
  name: "slate",
  d1: { name: "learn-mcp-step-21-auth", id: "2506171f-501c-4b5c-bdd8-03c6063bcf14" },
  hyperdrive: "4612b7f65bd046bbbc9e92c7a28a46fe",
};
const staging = {
  name: "slate-staging",
  d1: { name: "learn-mcp-step-21-staging-auth", id: "TODO-staging-d1-id" },
  hyperdrive: "TODO-staging-hyperdrive-id",
};

// `mode` is "development" under `npm run dev`, "test" under vitest, and
// "production" for a build or deploy unless --mode says otherwise. It is unset
// for commands such as `cf workers types`.
export default defineConfig(({ mode }) => {
  // A typo must not quietly deploy production.
  if (mode !== undefined && !["production", "staging", "development", "test"].includes(mode)) {
    throw new Error(`Unknown mode "${mode}". Use development, staging or production.`);
  }
  const local = mode === "development";
  const stage = mode === "staging" ? staging : production;
  const { name } = stage;
  if (mode === "staging" || mode === "production") {
    const missing = [stage.d1.id, stage.hyperdrive].filter((id) => id.startsWith("TODO"));
    if (missing.length) throw new Error(`${name} can't be built yet. Fill in cloudflare.config.ts: ${missing.join(", ")}.`);
  }
  return {
    worker: {
      name,
      entrypoint,
      // Kept from step 20: the installed local runtime supports dates up to
      // 2026-12-22. Node.js compatibility is on by default.
      compatibilityDate: "2026-12-18",
      // Workers Logs (our JSON lines, queryable by field) and traces, kept for
      // every request. At real traffic, lower the sampling rates.
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true, headSamplingRate: 1 },
        traces: { enabled: true, headSamplingRate: 1 },
      },
      env: {
        // Where this Worker is served: Better Auth's base URL and token issuer,
        // and ${BETTER_AUTH_URL}/mcp is the token audience.
        BETTER_AUTH_URL: bindings.text(local ? "http://localhost:8787" : `https://${name}.marjan-ahmed.workers.dev`),
        // Only in `npm run dev`: lets .dev.vars turn on Dynamic Client
        // Registration for the MCP Inspector (src/auth/index.ts).
        ...(local ? { ALLOW_DCR: bindings.secret() } : {}),

        // Secrets, so no values here: .dev.vars locally, and when deployed
        // `npx cf workers secrets update <NAME>` (you run that one).
        BETTER_AUTH_SECRET: bindings.secret(),
        // The OAuth client from Google Cloud (src/auth/options.ts).
        GOOGLE_CLIENT_ID: bindings.secret(),
        GOOGLE_CLIENT_SECRET: bindings.secret(),
        // Seals the confirmation a destructive tool asks for (src/confirm.ts).
        CONFIRM_STATE_KEY: bindings.secret(),

        // Safepay (src/billing/safepay.ts). Until all three are set, upgrade_plan
        // says that paying isn't open.
        SAFEPAY_API_KEY: bindings.secret(),
        SAFEPAY_SECRET_KEY: bindings.secret(),
        SAFEPAY_WEBHOOK_SECRET: bindings.secret(),
        // The emails that may pay in the sandbox. A secret because they are personal.
        SAFEPAY_TESTERS: bindings.secret(),

        // Which embedder turns text into vectors (src/embed.ts), for
        // search_books later. "test" is the stand-in the tests use.
        EMBEDDER: bindings.text("workers-ai"),
        // "on" adds stored_paper, which mixes AKU-EB's own questions into an exam.
        // Leave it off on a live server without AKU-EB's written permission.
        STORED_PAPERS: bindings.text("off"),
        // bge-m3 on Workers AI. There is no local simulator, so dev reaches the
        // real model; the tests turn that off.
        AI: bindings.ai({ dev: { remote: true } }),

        // Sign-in data only. cf takes the database ID and acts on the REMOTE
        // database unless you add --local:
        //   npx cf d1 migrations apply <id> --dir db/d1-auth --local
        DB: bindings.d1(stage.d1),

        // Learning records in Neon, as slate_app, with query caching OFF: its
        // cache can't see which person a transaction set (book lesson 19.9).
        // Locally the address comes from the git-ignored .env file.
        HYPERDRIVE: bindings.hyperdrive({ id: stage.hyperdrive }),
      },
    },
  };
});
