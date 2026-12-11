import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

// Build settings the Worker build (vite.config.ts) and the tests
// (vitest.config.ts) must share. Both replace entries Wrangler had in
// wrangler.jsonc.

// Was "alias": {"zod/v4": "zod"}. Without it the Worker can die at startup with
// "ZodLazy is not a constructor": the MCP SDK builds schemas as it loads, before
// a lazily loaded Zod is ready. The CommonJS build is always loaded in full.
export const workerResolve = {
  alias: { "zod/v4": createRequire(import.meta.url).resolve("zod") },
};

// Was "rules": [{ "type": "Text", "globs": ["**/*.md"] }]. Vite already imports
// .html as text, but not .md, which the skills (src/skills) need.
export function markdownAsText(): Plugin {
  return {
    name: "markdown-as-text",
    enforce: "pre",
    load(id) {
      if (!id.endsWith(".md")) return null;
      return { code: `export default ${JSON.stringify(readFileSync(id, "utf8"))};`, map: null };
    },
  };
}
