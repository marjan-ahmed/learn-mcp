import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { EVAL_CLIENT_PATH, EVAL_REDIRECT_URI } from "../src/auth/eval-client";
import { fetchClientMetadataResource } from "../src/auth/cimd-fetch";

// The eval script signs in with its own Client ID Metadata Document,
// served by this server. These tests check the document, and that our auth
// server reads it without fetching its own URL over the network.

const ORIGIN = env.BETTER_AUTH_URL;
const CLIENT_ID = `${ORIGIN}${EVAL_CLIENT_PATH}`;

describe("the eval script's OAuth client", () => {
  it("is served as a public client that may only return to a loopback address", async () => {
    const res = await exports.default.fetch(new Request(CLIENT_ID));
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc.client_id).toBe(CLIENT_ID);
    expect(doc.redirect_uris).toEqual([EVAL_REDIRECT_URI]);
    expect(doc.token_endpoint_auth_method).toBe("none");
  });

  // Only over https can the auth server use it as a client ID, and tests run on
  // http://localhost, so the sign-in itself is checked against a deployed server
  // (npm run eval:token). Here: the server reads its own document without a
  // network request, which a Worker could not make to its own URL.
  it("is read by the auth server without going over the network", async () => {
    const res = await fetchClientMetadataResource(CLIENT_ID);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { client_id: string }).client_id).toBe(CLIENT_ID);
  });
});
