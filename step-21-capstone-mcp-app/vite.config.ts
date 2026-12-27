import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import { workerResolve } from "./vite.shared.ts";

// Builds the Worker (`cf dev` and `cf build`). The Worker's name, bindings and
// exports are in cloudflare.config.ts. The widgets are built separately by
// scripts/build-widgets.ts, which ignores this file (configFile: false).
export default defineConfig({
  plugins: [cloudflare()],
  resolve: workerResolve,
  // The port BETTER_AUTH_URL names in cloudflare.config.ts.
  server: { port: 8787, strictPort: true },
});
