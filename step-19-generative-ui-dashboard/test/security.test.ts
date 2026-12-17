import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/auth/cimd-fetch";
import { RESOURCE, signAccessToken } from "./auth";
import { modernCall } from "./mcp";

// The security checks from the step 4 review: the CIMD fetcher, the token
// issuer, redirect URIs and sign-in rate limiting.

const ORIGIN = env.BETTER_AUTH_URL;
afterEach(() => vi.restoreAllMocks());

describe("the CIMD fetcher", () => {
  const DOC = "https://app.example.com/oauth/client.json";

  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses to follow a ${status} redirect`, async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response("moved", { status, headers: { location: "https://169.254.169.254/latest/meta-data" } }),
      );
      const res = await fetchClientMetadataResource(DOC, { headers: { accept: "application/json" } });

      expect(res.status).toBe(status);
      expect(res.headers.get("location")).toBeNull();
      // Asked fetch not to follow, and never fetched the Location URL.
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
    });
  }

  it("lets 304 Not Modified through with its cache headers", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 304, headers: { etag: '"v1"', "cache-control": "no-cache" } }),
    );
    const res = await fetchClientMetadataResource(DOC, { headers: { "if-none-match": '"v1"' } });
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe('"v1"');
  });

  it("still asks for redirect: manual when the caller asked to follow", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
    await fetchClientMetadataResource(DOC, { redirect: "follow" });
    expect(fetchSpy.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });

  it("refuses http, private hosts and methods other than GET or HEAD", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(fetchClientMetadataResource("http://app.example.com/c.json")).rejects.toThrow(/http:/);
    await expect(fetchClientMetadataResource("https://127.0.0.1/c.json")).rejects.toThrow(/non-public/);
    await expect(fetchClientMetadataResource("https://localhost/c.json")).rejects.toThrow(/non-public/);
    await expect(fetchClientMetadataResource(DOC, { method: "POST" })).rejects.toThrow(/POST/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// Starts a sign-in the way an AI app does, and returns our server's answer.
async function authorize(clientId: string, redirectUri: string): Promise<Response> {
  const url = new URL(`${ORIGIN}/api/auth/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "openid offline_access",
    state: "s",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    resource: RESOURCE,
  }).toString();
  return exports.default.fetch(new Request(url, { redirect: "manual" }));
}

function goesToSignIn(res: Response): boolean {
  const location = res.headers.get("location");
  return res.status === 302 && location !== null && new URL(location, ORIGIN).pathname === "/sign-in";
}

function clientDocument(clientId: string, redirectUri: string) {
  return {
    client_id: clientId,
    client_name: "Test app",
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

describe("client lookup during sign-in (CIMD)", () => {
  it("refuses a client whose document URL redirects", async () => {
    const clientId = `https://redirecting.example.com/${crypto.randomUUID()}.json`;
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url === clientId) return new Response(null, { status: 302, headers: { location: "https://evil.example/doc.json" } });
      return realFetch(input, init);
    });

    const res = await authorize(clientId, "https://redirecting.example.com/callback");
    expect(goesToSignIn(res)).toBe(false);
    expect(res.headers.get("location") ?? "").not.toContain("evil.example");
    expect(await res.text()).toContain("Metadata document fetch returned HTTP 302");
  });

  it("keeps a cached document when the client answers 304 to If-None-Match", async () => {
    const clientId = `https://cached.example.com/${crypto.randomUUID()}.json`;
    const redirectUri = "https://cached.example.com/callback";
    const seen: (string | null)[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url !== clientId) return realFetch(input, init);
      const ifNoneMatch = new Headers(init?.headers).get("if-none-match");
      seen.push(ifNoneMatch);
      // no-cache: keep the document, but check it is still current each time.
      const cacheHeaders = { etag: '"doc-v1"', "cache-control": "no-cache" };
      if (ifNoneMatch === '"doc-v1"') return new Response(null, { status: 304, headers: cacheHeaders });
      return Response.json(clientDocument(clientId, redirectUri), { headers: cacheHeaders });
    });

    expect(goesToSignIn(await authorize(clientId, redirectUri))).toBe(true);
    expect(goesToSignIn(await authorize(clientId, redirectUri))).toBe(true);
    // The second lookup revalidated, and the 304 was accepted.
    expect(seen).toEqual([null, '"doc-v1"']);
  });

  it("refuses a redirect URI the client's document doesn't list", async () => {
    const clientId = `https://honest.example.com/${crypto.randomUUID()}.json`;
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url === clientId) return Response.json(clientDocument(clientId, "https://honest.example.com/callback"));
      return realFetch(input, init);
    });

    for (const redirectUri of ["https://evil.example/steal", "https://honest.example.com/callback/../other"]) {
      const res = await authorize(clientId, redirectUri);
      expect(goesToSignIn(res)).toBe(false);
      expect(res.headers.get("location") ?? "").not.toContain("evil.example");
    }
  });
});

describe("token validation", () => {
  it("refuses a token from another issuer, even when correctly signed", async () => {
    const token = await signAccessToken({ iss: "https://other-auth.example.com", sub: "user_x" });
    const request = modernCall("list_company_members", {}, 1);
    const res = await exports.default.fetch(new Request(request, { headers: { ...Object.fromEntries(request.headers), authorization: `Bearer ${token}` } }));
    expect(res.status).toBe(401);
  });

  it("refuses a token with no azp (the client it was issued to)", async () => {
    const token = await signAccessToken({ azp: undefined, sub: "user_x" });
    const request = modernCall("list_company_members", {}, 1);
    const res = await exports.default.fetch(new Request(request, { headers: { ...Object.fromEntries(request.headers), authorization: `Bearer ${token}` } }));
    expect(res.status).toBe(401);
  });
});

describe("sign-in rate limiting", () => {
  it("answers 429 after too many password attempts from one address", async () => {
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await exports.default.fetch(
        new Request(`${ORIGIN}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN, "cf-connecting-ip": ip },
          body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password" }),
        }),
      );
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 3).every((s) => s === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});
