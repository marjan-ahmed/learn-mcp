import { env, exports } from "cloudflare:workers";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { READ_SCOPE, WRITE_SCOPE } from "../src/auth/scopes";
import { createTestUser, signAccessToken } from "./auth";
import { callTool, modernCall, readReply, useToken } from "./mcp";

// The scopes on the token, and the token checks themselves.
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
  const request = modernCall("my_progress", {}, 900);
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  return exports.default.fetch(new Request(request, { headers }));
}

describe("scopes on the token", () => {
  it("refuses a write tool with a 403 that names the scope it is missing", async () => {
    const user = await createTestUser();
    useToken(await readOnlyToken(user.userId, user.orgId));

    const res = await exports.default.fetch(modernCall("delete_my_data", {}, 901));

    expect(res.status).toBe(403);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("insufficient_scope");
    expect(challenge).toContain(WRITE_SCOPE);
    // The tool's own handler never ran: no JSON-RPC reply, nothing written.
    expect(await res.text()).not.toContain('"result"');
  });

  it("still lets the same token read", async () => {
    const user = await createTestUser();
    useToken(await readOnlyToken(user.userId, user.orgId));

    const res = await exports.default.fetch(modernCall("my_progress", {}, 902));

    expect(res.status).toBe(200);
    const reply = await readReply(res);
    expect(reply.error).toBeUndefined();
    expect(reply.result).toBeDefined();
  });

  it("refuses a token that carries no scope at all, on a read as well as a write", async () => {
    const user = await createTestUser();
    // No `scope` claim: the token says what it may not do, so it may do nothing
    // that is scoped, rather than everything.
    useToken(await signAccessToken({ sub: user.userId, [ORG_CLAIM]: user.orgId, scope: undefined }));

    for (const tool of ["my_progress", "delete_my_data"]) {
      const res = await exports.default.fetch(modernCall(tool, {}, 903));
      expect(res.status).toBe(403);
      expect(res.headers.get("www-authenticate") ?? "").toContain("insufficient_scope");
    }
  });

  it("answers a tools/call with the write scope held as well as the read scope", async () => {
    const user = await createTestUser();
    useToken(await signAccessToken({ sub: user.userId, [ORG_CLAIM]: user.orgId, scope: `${READ_SCOPE} ${WRITE_SCOPE}` }));

    const res = await exports.default.fetch(modernCall("my_progress", {}, 904));
    expect(res.status).toBe(200);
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
  // The signature, not just the claims, decides. A token with the right
  // issuer, audience and scopes, signed by a key that is not ours, is refused
  // before any of that is read.
  it("is refused when it is signed by another key", async () => {
    const user = await createTestUser();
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

    const res = await exports.default.fetch(modernCall("my_progress", {}, 905));

    expect(res.status).toBe(401);
    // No scope challenge and no result: it never got as far as a tool.
    expect(res.headers.get("www-authenticate") ?? "").not.toContain("insufficient_scope");
  });
});

describe("a token with both scopes", () => {
  it("reaches a write tool", async () => {
    const user = await createTestUser();
    useToken(await signAccessToken({ sub: user.userId, [ORG_CLAIM]: user.orgId, scope: `${READ_SCOPE} ${WRITE_SCOPE}` }));

    const result = await callTool("delete_my_data", {});
    // The tool ran: it asks for confirmation instead of asking for a scope.
    expect(JSON.stringify(result.content)).toContain("Nothing has changed yet");
  });
});
