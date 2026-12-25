// Builds every MCP Apps widget into one self-contained HTML file:
//   widgets/<name>/index.html  ->  dist/widgets/<name>.html
//
// "Self-contained" is the point. The host shows the page in a sandboxed iframe
// whose content security policy blocks outside scripts, styles and fonts by
// default, so React, our code and our CSS are all inlined into the one file
// (vite-plugin-singlefile). The Worker then imports that file as text
// (src/ui/widgets.ts) and serves it as a ui:// resource.
//
// singlefile can only inline one entry per build, so this loops: one Vite
// build per widget folder.
//
// Run with: npm run build:widgets   (also runs before npm test and npm run deploy)
import react from "@vitejs/plugin-react";
import { readdirSync, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const root = resolve(import.meta.dirname, "..");
const widgetsDir = join(root, "widgets");
const outDir = join(root, "dist", "widgets");

// Longest names first: Vite takes the first alias that matches.
const PREACT = [
  { find: /^react\/jsx-runtime$/, replacement: "preact/jsx-runtime" },
  { find: /^react-dom\/client$/, replacement: "preact/compat/client" },
  { find: /^react-dom$/, replacement: "preact/compat" },
  { find: /^react$/, replacement: "preact/compat" },
];

// Every folder in widgets/ with an index.html is a widget; shared/ is not.
const names = readdirSync(widgetsDir).filter((name) => existsSync(join(widgetsDir, name, "index.html")));
if (names.length === 0) throw new Error("No widgets found in widgets/*/index.html");

for (const [i, name] of names.entries()) {
  await build({
    root: join(widgetsDir, name),
    configFile: false,
    logLevel: "warn",
    plugins: [react(), viteSingleFile({ removeViteModuleLoader: true })],
    // The widgets are written in React and run on Preact's React-compatible
    // runtime. Claude's directory refuses a server whose pages total 2 MB or
    // more, and six copies of React DOM took them past it.
    resolve: { alias: PREACT },
    // Production React: smaller and no dev warnings in the chat.
    mode: "production",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      outDir,
      // The first build clears out old pages; later ones add theirs beside it.
      emptyOutDir: i === 0,
      target: "es2022",
      rollupOptions: {
        input: join(widgetsDir, name, "index.html"),
        // index.html -> <name>.html, so each widget keeps its own file.
        output: { entryFileNames: `${name}.js` },
      },
    },
  });
  // Vite names the page after its entry (index.html); give it the widget's name.
  const built = join(outDir, "index.html");
  const target = join(outDir, `${name}.html`);
  const { renameSync } = await import("node:fs");
  renameSync(built, target);
  const kb = (statSync(target).size / 1024).toFixed(1);
  console.log(`built ${name}.html (${kb} KB)`);
}
