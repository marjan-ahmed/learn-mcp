// npm run build:site
//
// Writes the website (src/site/pages.ts) as plain files into dist/site, which
// I upload to the Cloudflare Pages project "getslate" in the dashboard (Create
// deployment). The `cf` command can't upload to Pages yet.
// The Worker keeps only the connector and the sign-in pages.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createServer } from "vite";

const MCP_URL = "https://slate.marjan-ahmed.workers.dev/mcp";
const root = resolve(import.meta.dirname, "..");
const out = join(root, "dist", "site");

// Vite reads the TypeScript, because Node can't follow imports with no extension.
const vite = await createServer({ root, configFile: false, appType: "custom", logLevel: "warn", server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const pages = (await vite.ssrLoadModule("/src/site/pages.ts")) as typeof import("../src/site/pages.ts");
  const { iconResponse } = (await vite.ssrLoadModule("/src/auth/layout.ts")) as typeof import("../src/auth/layout.ts");
  const { fontResponse } = (await vite.ssrLoadModule("/src/auth/fonts.ts")) as typeof import("../src/auth/fonts.ts");

  // Pages serves docs.html at /docs, and 404.html for an unknown address.
  const files: Record<string, Response> = {
    "index.html": pages.homePage(),
    "docs.html": pages.docsPage(MCP_URL),
    "privacy.html": pages.privacyPage(),
    "terms.html": pages.termsPage(),
    "support.html": pages.supportPage(),
    "404.html": pages.notFoundPage(),
    "icon.svg": iconResponse(),
    "fonts/lexend.woff2": fontResponse("/fonts/lexend.woff2"),
    "fonts/caveat.woff2": fontResponse("/fonts/caveat.woff2"),
  };
  // A static file has no headers of its own, so the same policy goes in _headers.
  const policy = files["index.html"]!.headers.get("content-security-policy");
  if (!policy) throw new Error("The pages have no content security policy.");

  await rm(out, { recursive: true, force: true });
  for (const [name, res] of Object.entries(files)) {
    if (!res.ok) throw new Error(`${name}: ${res.status}`);
    await mkdir(dirname(join(out, name)), { recursive: true });
    await writeFile(join(out, name), new Uint8Array(await res.arrayBuffer()));
  }
  await writeFile(join(out, "_headers"), `/*\n  Content-Security-Policy: ${policy}\n  X-Content-Type-Options: nosniff\n\n/fonts/*\n  Cache-Control: public, max-age=31536000, immutable\n`);
  console.log(`${Object.keys(files).length} files written to dist/site.`);
} finally {
  await vite.close();
}
