import { env, exports } from "cloudflare:workers";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { READ_SCOPE, WRITE_SCOPE } from "../src/auth/scopes";
import { createTestUser, signAccessToken } from "./auth";
import { callTool, modernCall, modernRequest, readReply, useToken } from "./mcp";

// Step 16: the scopes on the token (risk R6 in SECURITY.md) and the token
// checks themselves (R7).
//
// A real client gets its token through the OAuth flow, which now issues both
// of this server's scopes unless the client asks for fewer. These tests build
// tokens by hand, so they can ask for exactly one scope, or for none, and see
// what the server does. Nothing here talks to a browser: the token is checked
// at /mcp exactly as a real one is.

const ISSUER = `${env.BETTER_AUTH_URL}/api/auth`;

// A token for this server carrying only the read scope: what a read-only
// dashboard would be issued if it asked for mcp:read and nothing else.
async function readOnlyToken(userId: string, orgId: string): Promise<string> {
  return signAccessToken({ sub: userId, [ORG_CLAIM]: orgId, scope: READ_SCOPE });
}

// A request with no Authorization header at all.
async function callWithoutToken(): Promise<Response> {
  const request = modernCall("list_company_members", {}, 900);
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  return exports.default.fetch(new Request(request, { headers }));
}

describe("scopes on the token", () => {
  it("refuses a write tool with a 403 that names the scope it is missing", async () => {
    const user = await createTestUser("admin");
    useToken(await readOnlyToken(user.userId, user.orgId));

    const res = await exports.default.fetch(modernCall("create_order", {}, 901));

    expect(res.status).toBe(403);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("insufficient_scope");
    expect(challenge).toContain(WRITE_SCOPE);
    // The tool's own handler never ran: no JSON-RPC reply, nothing written.
    expect(await res.text()).not.toContain('"result"');
  });

  it("still lets the same token read", async () => {
    const user = await createTestUser("admin");
    useToken(await readOnlyToken(user.userId, user.orgId));

    const res = await exports.default.fetch(modernCall("list_company_members", {}, 902));

    expect(res.status).toBe(200);
    const reply = await readReply(res);
    expect(reply.error).toBeUndefined();
    expect(reply.result).toBeDefined();
  });

  it("refuses a token that carries no scope at all, on a read as well as a write", async () => {
    const user = await createTestUser("admin");
    // No `scope` claim: the token says what it may not do, so it may do nothing
    // that is scoped, rather than everything.
    useToken(await signAccessToken({ sub: user.userId, [ORG_CLAIM]: user.orgId, scope: undefined }));

    for (const tool of ["list_company_members", "create_order"]) {
      const res = await exports.default.fetch(modernCall(tool, {}, 903));
      expect(res.status).toBe(403);
      expect(res.headers.get("www-authenticate") ?? "").toContain("insufficient_scope");
    }
  });

  it("answers a tools/call with the write scope held as well as the read scope", async () => {
    const user = await createTestUser("admin");
    useToken(await signAccessToken({ sub: user.userId, [ORG_CLAIM]: user.orgId, scope: `${READ_SCOPE} ${WRITE_SCOPE}` }));

    const res = await exports.default.fetch(modernCall("list_company_members", {}, 904));
    expect(res.status).toBe(200);
  });
});

describe("scopes on the extension methods", () => {
  // events/subscribe and tasks/cancel are not tools, so requireScopes never
  // sees them: their scopes are answered by the resolver in src/server.ts.
  it("refuses events/subscribe to a read-only token with the same 403", async () => {
    const user = await createTestUser("admin");
    useToken(await readOnlyToken(user.userId, user.orgId));

    const res = await exports.default.fetch(modernRequest("events/subscribe", {}));

    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate") ?? "").toContain(WRITE_SCOPE);
  });

  it("lets a read-only token read the events it is allowed to read", async () => {
    const user = await createTestUser("admin");
    useToken(await readOnlyToken(user.userId, user.orgId));

    const res = await exports.default.fetch(modernRequest("events/list", {}));

    expect(res.status).toBe(200);
    const reply = await readReply(res);
    expect(reply.error).toBeUndefined();
  });
});

describe("the 401 challenge", () => {
  it("tells a client which scopes to ask for before it starts", async () => {
    const res = await callWithoutToken();

    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain(READ_SCOPE);
    expect(challenge).toContain(WRITE_SCOPE);
  });
});

describe("a forged token", () => {
  // R7: the signature, not just the claims, decides. A token with the right
  // issuer, audience and scopes, signed by a key that is not ours, is refused
  // before any of that is read.
  it("is refused when it is signed by another key", async () => {
    const user = await createTestUser("admin");
    const notOurKey = new TextEncoder().encode("this-is-not-this-server-signing-key-0123456789abcdef");
    const now = Math.floor(Date.now() / 1000);
    const forged = await new SignJWT({
      iss: ISSUER,
      aud: `${env.BETTER_AUTH_URL}/mcp`,
      azp: "https://client.example.com/oauth/client.json",
      sub: user.userId,
      [ORG_CLAIM]: user.orgId,
      scope: `${READ_SCOPE} ${WRITE_SCOPE}`,
      iat: now,
      exp: now + 3600,
    })
      .setProtectedHeader({ alg: "HS256", kid: "not-our-key" })
      .sign(notOurKey);
    useToken(forged);

    const res = await exports.default.fetch(modernCall("list_company_members", {}, 905));

    expect(res.status).toBe(401);
    // No scope challenge and no result: it never got as far as a tool.
    expect(res.headers.get("www-authenticate") ?? "").not.toContain("insufficient_scope");
  });
});

describe("a token with both scopes", () => {
  it("reaches a write tool", async () => {
    const user = await createTestUser("admin");
    useToken(await signAccessToken({ sub: user.userId, [ORG_CLAIM]: user.orgId, scope: `${READ_SCOPE} ${WRITE_SCOPE}` }));

    // clear_draft writes (it deletes the caller's draft lines) but is safe to
    // run in a test: an empty draft is simply left empty. What matters here is
    // that the scope check let it through, so the reply is a tool result.
    const result = await callTool("clear_draft", {});
    expect(result.isError).not.toBe(true);
  });
});
