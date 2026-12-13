// npm run eval:token
//
// Gets a real access token for the staging server, for the eval script, the
// same way Claude or ChatGPT gets one: OAuth 2.1 with PKCE. It opens the
// server's sign-in page in your browser; you sign in and approve on the
// consent page; the server sends the code back to a tiny listener on
// 127.0.0.1 here; the script trades it for a token and saves it in the
// git-ignored .env.evals as EVAL_MCP_TOKEN. The token lasts an hour, so run
// this again before an eval run if it has expired.
//
// The client is the eval script's own Client ID Metadata Document, served by
// the server at /oauth/eval-client.json (src/auth/eval-client.ts).

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { exec } from "node:child_process";

const ENV_FILE = ".env.evals";
const PORT = 8976;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const SCOPES = "openid offline_access mcp:read mcp:write";

const base = (process.env.EVAL_MCP_URL ?? "https://learn-mcp-step-18.marjan-ahmed.workers.dev/mcp").replace(/\/mcp$/, "");
const clientId = `${base}/oauth/eval-client.json`;

const b64url = (buf: Buffer) => buf.toString("base64url");
const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = b64url(randomBytes(16));

const authorize = new URL(`${base}/api/auth/oauth2/authorize`);
authorize.search = new URLSearchParams({
  response_type: "code",
  client_id: clientId,
  redirect_uri: REDIRECT_URI,
  scope: SCOPES,
  state,
  code_challenge: challenge,
  code_challenge_method: "S256",
  resource: `${base}/mcp`,
}).toString();

// Writes KEY=value into .env.evals, keeping every other line as it was.
function saveVar(key: string, value: string): void {
  const lines = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8").split(/\r?\n/).filter((l) => l !== "" && !l.startsWith(`${key}=`)) : [];
  lines.push(`${key}=${value}`);
  writeFileSync(ENV_FILE, `${lines.join("\n")}\n`);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  if (url.pathname !== "/callback") {
    res.writeHead(404).end();
    return;
  }
  const finish = (status: number, message: string) => {
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(message);
    console.log(message);
    server.close();
  };
  if (url.searchParams.get("state") !== state) return finish(400, "State did not match: start again with npm run eval:token.");
  const error = url.searchParams.get("error");
  if (error) return finish(400, `Sign-in was not completed: ${error} ${url.searchParams.get("error_description") ?? ""}`);
  const code = url.searchParams.get("code");
  if (!code) return finish(400, "No code came back.");

  const tokenRes = await fetch(`${base}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${base}/mcp`,
    }),
  });
  const body = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!tokenRes.ok || !body.access_token) {
    return finish(500, `The token request failed (${tokenRes.status}): ${body.error ?? ""} ${body.error_description ?? ""}`);
  }
  saveVar("EVAL_MCP_URL", `${base}/mcp`);
  saveVar("EVAL_MCP_TOKEN", body.access_token);
  // Never print the token itself.
  finish(200, `Signed in. Saved EVAL_MCP_TOKEN in ${ENV_FILE} (valid for about ${Math.round((body.expires_in ?? 3600) / 60)} minutes). You can close this tab.`);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Opening the sign-in page for ${base} in your browser. If it doesn't open, visit:\n${authorize}\n`);
  const opener = process.platform === "win32" ? `start "" "${authorize}"` : process.platform === "darwin" ? `open "${authorize}"` : `xdg-open "${authorize}"`;
  exec(opener);
});
