import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// POST /accept-invitation must refuse a form posted from another site (a chat
// app's page, or any foreign origin), and must not refuse our own page. Our
// own page passes the origin check and then fails later (no session or no such
// invitation), which is fine here: these tests only check the origin gate.

const ORIGIN = env.BETTER_AUTH_URL;
const REFUSED = "didn't come from Stockroom";

async function post(headers: Record<string, string>): Promise<Response> {
  return exports.default.fetch(
    new Request(new URL("/accept-invitation", ORIGIN), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: "id=some-id",
      redirect: "manual",
    }),
  );
}

describe("accept-invitation origin check", () => {
  it("lets our own page through (same-origin)", async () => {
    const res = await post({ "sec-fetch-site": "same-origin", origin: new URL(ORIGIN).origin });
    expect(res.status).not.toBe(403);
    expect(await res.text()).not.toContain(REFUSED);
  });

  it("refuses a cross-site post from a chat app", async () => {
    const res = await post({ "sec-fetch-site": "cross-site", origin: "https://chatgpt.com" });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain(REFUSED);
  });

  it("refuses a foreign origin with no Sec-Fetch-Site", async () => {
    const res = await post({ origin: "https://example.test" });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain(REFUSED);
  });
});
