import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import { workerResolve, markdownAsText } from "./vite.shared.ts";

// Builds the Worker (`cf dev` and `cf build`). The Worker's name, bindings and
// exports are in cloudflare.config.ts. The widgets are built separately by
// scripts/build-widgets.ts, which ignores this file (configFile: false).
export default defineConfig({
  plugins: [markdownAsText(), cloudflare()],
  resolve: workerResolve,
  // The port `wrangler dev` used, and the one BETTER_AUTH_URL in .dev.vars names.
  server: { port: 8787, strictPort: true },
});
