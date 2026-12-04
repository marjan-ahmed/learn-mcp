import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const CALLERS = 20;
const names = Array.from({ length: CALLERS }, (_, i) => `Visitor-${String(i + 1).padStart(2, "0")}`);

const baseHeaders = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

// A 2026-07-28 request: no handshake and no session. The protocol version and
// the client's details travel in `_meta` on every request.
function modernGreet(name: string, id: number): Request {
  return new Request("https://example.com/mcp", {
    method: "POST",
    headers: { ...baseHeaders, "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "greet" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
        },
      },
    }),
  });
}

// A 2025-era request, which some clients still send. The SDK serves it with a
// fresh server per request too, so it must pass the same test.
function legacyGreet(name: string, id: number): Request {
  return new Request("https://example.com/mcp", {
    method: "POST",
    headers: { ...baseHeaders, "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "greet", arguments: { name } } }),
  });
}

type Reply = { id: number; result?: { structuredContent: { greeting: string } }; error?: unknown };

// Legacy replies come back as one server-sent event, so read the `data:` line.
async function readReply(res: Response): Promise<Reply> {
  const text = await res.text();
  const data = text.startsWith("event:") ? text.split("\n").find((l) => l.startsWith("data:"))!.slice(5) : text;
  return JSON.parse(data) as Reply;
}

async function expectOwnGreetings(make: (name: string, id: number) => Request) {
  // Fire all 20 at once, so the requests overlap inside one Worker isolate.
  const responses = await Promise.all(names.map((name, i) => exports.default.fetch(make(name, i + 1))));
  const replies = await Promise.all(responses.map(readReply));

  for (const [i, name] of names.entries()) {
    const reply = replies[i]!;
    expect(reply.error, `call ${i + 1} returned a JSON-RPC error`).toBeUndefined();
    expect(reply.id, "the reply belongs to this request").toBe(i + 1);
    // Exact match: it greets this caller, not one of the other 19.
    expect(reply.result?.structuredContent.greeting).toBe(`Hello, ${name}! Welcome to Stockroom's MCP server.`);
  }
}

describe("a stateless MCP server", () => {
  it("gives 20 concurrent greet calls (2026-07-28) each their own name", () => expectOwnGreetings(modernGreet));
  it("gives 20 concurrent greet calls (2025-era clients) each their own name", () => expectOwnGreetings(legacyGreet));
});
