import { env, exports } from "cloudflare:workers";
import { vi } from "vitest";
import { getAuth } from "../src/auth";

// Google sign-in without Google. The test sends the browser's requests, and
// answers the one call our server makes to Google (code for tokens) itself.

export const ORIGIN: string = env.BETTER_AUTH_URL;
const TOKEN_URL = "https://oauth2.googleapis.com/token";

export type GoogleUser = { sub: string; email: string; name: string; email_verified?: boolean };
export const newGoogleUser = (name = "Test Person"): GoogleUser => {
  const id = crypto.randomUUID();
  return { sub: `google-${id}`, email: `${id}@example.com`, name };
};

// A tiny cookie jar, because the browser normally keeps the cookies.
export function cookieJar() {
  const cookies = new Map<string, string>();
  return {
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
    store(res: Response) {
      for (const line of res.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const eq = pair!.indexOf("=");
        cookies.set(pair!.slice(0, eq).trim(), pair!.slice(eq + 1));
      }
    },
  };
}
export type Jar = ReturnType<typeof cookieJar>;

const b64 = (v: unknown) => btoa(JSON.stringify(v)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

// Answers chosen URLs; every other request goes out as usual.
export function serve(answers: Record<string, () => Response>) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    return answers[url] ? answers[url]() : realFetch(input, init);
  });
}

export const googleAnswers = (user: GoogleUser) => ({
  [TOKEN_URL]: () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: "https://accounts.google.com", aud: "test-google-client", iat: now, exp: now + 3600, email_verified: true, picture: "https://example.com/photo.png", ...user };
    return Response.json({
      access_token: "google-access-token",
      refresh_token: "google-refresh-token",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "openid email profile",
      id_token: `${b64({ alg: "RS256", kid: "test" })}.${b64(claims)}.c2ln`,
    });
  },
});

// Presses "Continue with Google" and comes back. Returns the last redirect.
// `oauthQuery` is the signed request /sign-in carries during a connection.
export async function signIn(jar: Jar, user: GoogleUser, oauthQuery?: string): Promise<Response> {
  const spy = vi.isMockFunction(globalThis.fetch) ? null : serve(googleAnswers(user));
  const ip = `198.51.100.${Math.floor(Math.random() * 250) + 1}`;
  const start = await exports.default.fetch(
    new Request(`${ORIGIN}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN, cookie: jar.header(), "cf-connecting-ip": ip, "user-agent": "Test Browser" },
      body: JSON.stringify({ provider: "google", callbackURL: "/sign-in", errorCallbackURL: "/sign-in", ...(oauthQuery ? { oauth_query: oauthQuery } : {}) }),
    }),
  );
  if (start.status !== 200) throw new Error(`sign-in/social answered ${start.status}: ${await start.text()}`);
  jar.store(start);
  const google = new URL(((await start.json()) as { url: string }).url);
  const back = new URL(google.searchParams.get("redirect_uri")!);
  back.search = new URLSearchParams({ code: "test-code", state: google.searchParams.get("state")! }).toString();
  const res = await exports.default.fetch(
    new Request(back, { headers: { cookie: jar.header(), accept: "text/html", "sec-fetch-mode": "navigate", "cf-connecting-ip": ip, "user-agent": "Test Browser" }, redirect: "manual" }),
  );
  jar.store(res);
  spy?.mockRestore();
  return res;
}

export async function sessionOf(jar: Jar) {
  return getAuth().api.getSession({ headers: new Headers({ cookie: jar.header() }) });
}
