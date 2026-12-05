import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { legacyCall, modernCall, readReply, type Args } from "./mcp";

const CALLERS = 20;
const accounts = Array.from({ length: CALLERS }, (_, i) => `Account-${String(i + 1).padStart(2, "0")}`);

async function expectOwnNotes(make: (tool: string, args: Args, id: number) => Request) {
  // Fire all 20 at once, so the requests overlap inside one Worker isolate.
  const responses = await Promise.all(
    accounts.map((account, i) =>
      exports.default.fetch(make("create_note", { account, kind: "call", text: `Called ${account}.` }, i + 1)),
    ),
  );
  const replies = await Promise.all(responses.map(readReply));

  for (const [i, account] of accounts.entries()) {
    const reply = replies[i]!;
    expect(reply.error, `call ${i + 1} returned a JSON-RPC error`).toBeUndefined();
    expect(reply.id, "the reply belongs to this request").toBe(i + 1);
    // Exact match: it saved this caller's note, not one of the other 19.
    expect(reply.result?.structuredContent.note.account).toBe(account);
    expect(reply.result?.structuredContent.note.text).toBe(`Called ${account}.`);
  }
}

describe("a stateless MCP server", () => {
  it("gives 20 concurrent create_note calls (2026-07-28) each their own note", () => expectOwnNotes(modernCall));
  it("gives 20 concurrent create_note calls (2025-era clients) each their own note", () => expectOwnNotes(legacyCall));
});
