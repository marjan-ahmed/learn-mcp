import { exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestUser, type TestUser } from "./auth";
import { legacyCall, modernCall, readReply, useToken, type Args } from "./mcp";
import { addAttempt, deleteRowsOf, requireDatabase } from "./neon";

// Ten people call at once inside one Worker. Each must get their own marks,
// never a neighbour's: the proof that nothing from one request is kept in the
// Worker for another.
let people: TestUser[];

beforeAll(async () => {
  requireDatabase();
  people = await Promise.all(Array.from({ length: 10 }, () => createTestUser()));
  await Promise.all(people.map((p) => addAttempt(p, { slo: p.userId.slice(-18), marks: 1 })));
});
afterAll(() => deleteRowsOf(people));

async function expectOwnAnswers(make: (tool: string, args: Args, id: number) => Request) {
  const requests = people.map((p, i) => {
    useToken(p.token);
    return make("my_progress", {}, i + 1);
  });
  const replies = await Promise.all(requests.map(async (r) => readReply(await exports.default.fetch(r))));
  for (const [i, reply] of replies.entries()) {
    expect(reply.id).toBe(i + 1);
    expect(reply.result?.isError, reply.result?.content?.[0]?.text).toBeFalsy();
    expect(reply.result?.structuredContent.slos.map((s: { slo: string }) => s.slo)).toEqual([people[i]!.userId.slice(-18)]);
  }
}

describe("a stateless MCP server", () => {
  it("gives 10 concurrent callers (2026-07-28) each their own answer", () => expectOwnAnswers(modernCall));
  it("gives 10 concurrent callers (2025-era clients) each their own answer", () => expectOwnAnswers(legacyCall));
});
