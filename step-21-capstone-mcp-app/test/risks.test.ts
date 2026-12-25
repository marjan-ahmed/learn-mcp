import { exports } from "cloudflare:workers";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { postSigned, type Fetcher } from "../src/events/webhook";
import { plain } from "../widgets/shared/untrusted";
import { createTestUser, type TestUser } from "./auth";
import { authHeader, useToken } from "./mcp";

// Step 16: the tests SECURITY.md was still missing after prompts 4 to 6. Each
// describe names the risk it proves. Every other risk's tests are listed in
// SECURITY.md section 9.

let user: TestUser;
beforeAll(async () => {
  user = await createTestUser("admin");
  useToken(user.token);
});

const post = (body: string, headers: Record<string, string> = {}) =>
  exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...authHeader(), ...headers },
      body,
    }),
  );

describe("R8: malformed and oversized requests", () => {
  it("answers malformed JSON with a JSON-RPC error, not a crash", async () => {
    const res = await post("{ this is not json");
    expect(res.status).toBeLessThan(500);
    const text = await res.text();
    expect(text).toMatch(/-32700|Parse error|parse/i);
  });

  it("refuses a body over 1 MB with 413, before reading it", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { padding: "x".repeat(1_100_000) } });
    const res = await post(big, { "content-length": String(big.length) });
    expect(res.status).toBe(413);
  });

  it("refuses a JSON-RPC message that names no method", async () => {
    const res = await post(JSON.stringify({ jsonrpc: "2.0", id: 1 }));
    expect(res.status).toBeLessThan(500);
    expect(await res.text()).toMatch(/error/);
  });
});

describe("R7: no token passthrough", () => {
  it("a webhook delivery carries only the webhook signature headers, never the user's token", async () => {
    let sent: Headers | undefined;
    const fetcher: Fetcher = async (_url, init) => {
      sent = new Headers(init.headers as Record<string, string>);
      return new Response("ok");
    };
    const secret = `whsec_${btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 7)))}`;
    await postSigned({ url: "https://hooks.example.com/r7", secret, webhookId: "msg_r7", subscriptionId: "sub_r7", body: "{}", fetcher });
    expect(sent!.get("authorization")).toBeNull();
    expect(sent!.get("cookie")).toBeNull();
    const all = JSON.stringify([...sent!]);
    expect(all).not.toContain(user.token);
    expect(all).not.toContain(secret); // the secret signs; it is never sent
  });
});

describe("R13: untrusted text in a widget", () => {
  it("renders a name holding HTML as text, with hidden characters removed", () => {
    const evil = 'Acme<img src=x onerror="alert(1)">‮gnp.exe';
    const html = renderToStaticMarkup(createElement("span", { className: "ot-customer" }, plain(evil)));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("‮");
  });
});
