import { exports } from "cloudflare:workers";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { plain } from "../widgets/shared/untrusted";
import { createTestUser, type TestUser } from "./auth";
import { authHeader, useToken } from "./mcp";

let user: TestUser;
beforeAll(async () => {
  user = await createTestUser();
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

describe("malformed and oversized requests", () => {
  it("answers malformed JSON with a JSON-RPC error, not a crash", async () => {
    const res = await post("{ this is not json");
    expect(res.status).toBeLessThan(500);
    const text = await res.text();
    expect(text).toMatch(/-32700|Parse error|parse/i);
  });

  it("refuses a body over 100 KB with 413, before reading it", async () => {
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

describe("untrusted text in a widget", () => {
  it("renders a name holding HTML as text, with hidden characters removed", () => {
    const evil = 'Acme<img src=x onerror="alert(1)">‮gnp.exe';
    const html = renderToStaticMarkup(createElement("span", { className: "name" }, plain(evil)));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("‮");
  });
});
