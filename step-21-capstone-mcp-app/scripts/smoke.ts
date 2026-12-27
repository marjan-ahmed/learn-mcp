// npm run smoke -- https://slate-staging.<you>.workers.dev
//
// Is a deployed server up and still locked? Run it after every deploy and every
// rollback. It needs no sign-in, so it can't see whether the tools work: try one
// from Claude as well.
const origin = new URL(process.argv[2] ?? "").origin;

const checks: [string, () => Promise<boolean>][] = [
  ["the website opens", async () => (await fetch(`${origin}/`)).status === 200],
  ["the privacy page opens", async () => (await fetch(`${origin}/privacy`)).status === 200],
  ["the sign-in page opens", async () => (await fetch(`${origin}/sign-in`)).status === 200],
  [
    "/mcp refuses a call with no token, and says where to sign in",
    async () => {
      const res = await fetch(`${origin}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
      return res.status === 401 && (res.headers.get("www-authenticate") ?? "").includes("resource_metadata=");
    },
  ],
  [
    // Reads D1, so it also shows the sign-in database and its tables are there.
    "tokens are issued for this server",
    async () => ((await (await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)).json()) as { resource?: string }).resource === `${origin}/mcp`,
  ],
  ["the signing keys are served", async () => (((await (await fetch(`${origin}/api/auth/jwks`)).json()) as { keys?: unknown[] }).keys ?? []).length > 0],
];

let failed = 0;
for (const [what, check] of checks) {
  const ok = await check().catch(() => false);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
}
console.log(`${origin}: ${checks.length - failed} of ${checks.length} passed.`);
if (failed) process.exitCode = 1;
