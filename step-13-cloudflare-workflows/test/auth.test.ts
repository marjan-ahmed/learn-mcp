import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { shouldAllowDcr } from "../src/auth";
import { ORG_CLAIM } from "../src/auth/claims";
import { createTestUser, RESOURCE, removeMember, setRole, signAccessToken } from "./auth";
import { modernCall, readReply } from "./mcp";

// A tools/call with whatever Authorization header the test gives it. The probe
// is list_company_members because it reads only D1, so these token tests never
// wait on Neon. It is admins only, so "accepts" tests sign in an admin.
function callWith(authorization: string | null): Promise<Response> {
  const request = modernCall("list_company_members", {}, 1);
  const headers = new Headers(request.headers);
  if (authorization === null) headers.delete("authorization");
  else headers.set("authorization", authorization);
  return exports.default.fetch(new Request(request, { headers }));
}

describe("the /mcp endpoint needs a token", () => {
  it("answers 401 with the discovery link when there is no token", async () => {
    const res = await callWith(null);
    expect(res.status).toBe(401);
    // Claude and ChatGPT follow this header to find our sign-in.
    expect(res.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost:8787/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("publishes protected-resource metadata that names our auth server", async () => {
    const res = await exports.default.fetch("http://localhost:8787/.well-known/oauth-protected-resource/mcp");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      resource: RESOURCE,
      authorization_servers: ["http://localhost:8787/api/auth"],
    });
  });

  it("publishes auth server metadata with CIMD on and no open client registration", async () => {
    const res = await exports.default.fetch("http://localhost:8787/.well-known/oauth-authorization-server/api/auth");
    expect(res.status).toBe(200);
    const metadata = (await res.json()) as Record<string, unknown>;
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.registration_endpoint).toBeUndefined();
  });

  it("refuses a token that isn't a valid signed token", async () => {
    expect((await callWith("Bearer not-a-real-token")).status).toBe(401);
  });

  it("refuses a token made for another server (audience)", async () => {
    const { userId, orgId } = await createTestUser("admin");
    const token = await signAccessToken({ sub: userId, [ORG_CLAIM]: orgId, aud: "https://other.example.com/mcp" });
    expect((await callWith(`Bearer ${token}`)).status).toBe(401);
  });

  it("refuses an expired token", async () => {
    const { userId, orgId } = await createTestUser("admin");
    const past = Math.floor(Date.now() / 1000) - 7200;
    const token = await signAccessToken({ sub: userId, [ORG_CLAIM]: orgId, iat: past, exp: past + 3600 });
    expect((await callWith(`Bearer ${token}`)).status).toBe(401);
  });

  it("accepts a valid token", async () => {
    const { token } = await createTestUser("admin");
    const res = await callWith(`Bearer ${token}`);
    expect(res.status).toBe(200);
    expect((await readReply(res)).result?.isError).toBeFalsy();
  });
});

describe("the company comes from the token, the role from the database", () => {
  it("refuses a token with no company in it", async () => {
    const { userId } = await createTestUser("admin");
    const token = await signAccessToken({ sub: userId });
    expect((await callWith(`Bearer ${token}`)).status).toBe(403);
  });

  it("refuses a token for a company the user doesn't belong to", async () => {
    const { userId } = await createTestUser("admin");
    const other = await createTestUser("admin");
    const token = await signAccessToken({ sub: userId, [ORG_CLAIM]: other.orgId });
    expect((await callWith(`Bearer ${token}`)).status).toBe(403);
  });

  it("refuses a removed member on the next call, even with a token that hasn't expired", async () => {
    const { userId, orgId, token } = await createTestUser("member");
    expect((await callWith(`Bearer ${token}`)).status).toBe(200);

    await removeMember(userId, orgId);
    const res = await callWith(`Bearer ${token}`);
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).toContain("no longer a member");
  });

  it("refuses a role the server doesn't know", async () => {
    const { userId, orgId, token } = await createTestUser("member");
    await setRole(userId, orgId, "owner");
    expect((await callWith(`Bearer ${token}`)).status).toBe(403);
  });
});

describe("Dynamic Client Registration is for local testing only", () => {
  it("is on only with ALLOW_DCR=true on a localhost server", () => {
    expect(shouldAllowDcr("true", "http://localhost:8787")).toBe(true);
    expect(shouldAllowDcr("true", "http://127.0.0.1:8787")).toBe(true);
    // Set on the deployed Worker by mistake: still off.
    expect(shouldAllowDcr("true", "https://learn-mcp-step-13.example.workers.dev")).toBe(false);
    // Not set: off, even locally.
    expect(shouldAllowDcr(undefined, "http://localhost:8787")).toBe(false);
    expect(shouldAllowDcr("1", "http://localhost:8787")).toBe(false);
  });
});
