// Secrets aren't in wrangler.jsonc, so `wrangler types` can't see them.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    SETUP_TOKEN: string;
  }
}
