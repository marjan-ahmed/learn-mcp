import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { env } from "cloudflare:workers";
import { EVAL_CLIENT_PATH, evalClientDocument } from "./eval-client";

// How our auth server fetches a Client ID Metadata Document (CIMD).
//
// With CIMD, an AI app's client ID is an HTTPS URL, for example ChatGPT's
// https://chatgpt.com/oauth/client.json. When the app starts a sign-in, our
// server fetches that URL to learn the app's name and allowed redirect URIs.
// Fetching a URL that someone else chose is a classic way to attack a server
// (server-side request forgery), so this fetcher is deliberately strict.
//
// Better Auth ships a fetcher in @better-auth/cimd/node, but it is built on
// node:dns and node:https with DNS pinning, which the Workers runtime does not
// offer. On Workers we use fetch(), and Cloudflare's network already refuses
// to connect a Worker to private and internal addresses. On top of that:
//   - only https URLs, and only GET or HEAD
//   - no IP-literal or special-use hosts (localhost, 127.0.0.1,
//     169.254.169.254, ...)
//   - redirects are never followed: 301, 302, 303, 307 and 308 come back as
//     an empty response with that status and no Location, which Better Auth
//     treats as a failed client lookup. A redirect could otherwise send our
//     server to a URL the client ID never named.
//   - 304 Not Modified passes through untouched, because Better Auth
//     revalidates its cached copy of a document with If-None-Match (and
//     If-Modified-Since) and needs the 304, with its cache headers, to keep it.
// Better Auth already checks the client ID URL itself; these checks also cover
// the other URLs it fetches for a client, such as its jwks_uri.

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();

  // The eval script's client document lives on this server. A Worker
  // can't fetch its own workers.dev URL, so answer it here, without the network.
  if (url.origin === new URL(env.BETTER_AUTH_URL).origin && url.pathname === EVAL_CLIENT_PATH) {
    return evalClientDocument(url.origin);
  }

  if (url.protocol !== "https:") {
    throw new TypeError(`Refusing to fetch client metadata over ${url.protocol} (${url.origin})`);
  }
  if (!isPublicRoutableHost(url.hostname)) {
    throw new TypeError(`Refusing to fetch client metadata from a non-public host (${url.hostname})`);
  }
  if (method !== "GET" && method !== "HEAD") {
    throw new TypeError(`Refusing to fetch client metadata with ${method}`);
  }

  // redirect: "manual" returns a 3xx response instead of following it, even
  // if the caller or the Request asked to follow.
  let response: Response;
  try {
    response = await fetch(input, { ...init, redirect: "manual" });
  } catch (err) {
    // Logged because Better Auth turns any failure here into a bare 500 at sign-in.
    console.warn(`cimd fetch ${url.origin}${url.pathname} failed: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
  if (!response.ok && response.status !== 304) {
    console.warn(`cimd fetch ${url.origin}${url.pathname}: ${response.status} ${response.headers.get("content-type") ?? ""} cf-mitigated=${response.headers.get("cf-mitigated") ?? "-"}`);
  }

  if (REDIRECT_STATUSES.has(response.status)) {
    // Drop the body unread and the Location header, so nothing downstream
    // can follow the redirect by mistake.
    await response.body?.cancel();
    return new Response(null, { status: response.status, statusText: "Redirect not followed" });
  }
  // Everything else, 304 included, goes back to Better Auth as it came.
  return response;
};
