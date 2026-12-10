import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { QUESTION_NAMES } from "../src/sales/questions";
import { legacyCall, modernCall, readReply, type Args } from "./mcp";

// 20 calls at once, each asking a different question (the ten questions, each
// with two limits). Every reply must answer its own request, never a neighbour's:
// the proof that nothing from one request is kept in the Worker for another.
const calls = QUESTION_NAMES.flatMap((question) => [
  { question, limit: 3 },
  { question, limit: 7 },
]);

async function expectOwnAnswers(make: (tool: string, args: Args, id: number) => Request) {
  // Warm Neon first. A suspended compute takes seconds to resume, and 20 cold
  // starts fired at once would measure the database, not this server. One
  // read-only call resumes it, so the burst below tests statelessness.
  await readReply(await exports.default.fetch(make("answer_business_question", calls[0]!, 0)));

  // Fire all 20 at once, so the requests overlap inside one Worker isolate,
  // each with its own Postgres connection.
  const responses = await Promise.all(
    calls.map((args, i) => exports.default.fetch(make("answer_business_question", args, i + 1))),
  );
  const replies = await Promise.all(responses.map(readReply));

  for (const [i, args] of calls.entries()) {
    const reply = replies[i]!;
    expect(reply.error, `call ${i + 1} returned a JSON-RPC error`).toBeUndefined();
    expect(reply.id, "the reply belongs to this request").toBe(i + 1);
    expect(reply.result?.isError, `call ${i + 1}: ${reply.result?.content?.[0]?.text}`).toBeFalsy();
    // It answered this caller's question, not one of the other 19.
    expect(reply.result?.structuredContent.question).toBe(args.question);
  }
}

describe("a stateless MCP server", () => {
  it("gives 20 concurrent calls (2026-07-28) each their own answer", () => expectOwnAnswers(modernCall));
  it("gives 20 concurrent calls (2025-era clients) each their own answer", () => expectOwnAnswers(legacyCall));
});
