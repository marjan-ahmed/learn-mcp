import { createRequestStateCodec } from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { argsDigest, CONFIRM_INPUT_KEY, normaliseCode, REFUSAL_META_KEY, type ConfirmPayload } from "../src/confirm";
import { createTestUser, type TestUser } from "./auth";
import { authHeader, confirmationOf, readReply, useToken, type Args } from "./mcp";
import { addAttempt, deleteRowsOf, requireDatabase, withOwner } from "./neon";

// The confirmation a destructive tool asks for, and every way a retry is
// refused. delete_my_data is the tool: ann's attempt must still be there after
// every refusal.

let ann: TestUser, eve: TestUser;
const made: TestUser[] = [];
const TOOL = "delete_my_data";

async function student(): Promise<TestUser> {
  const user = await createTestUser();
  made.push(user);
  await addAttempt(user, { slo: "slo-x", marks: 1 });
  return user;
}

beforeAll(async () => {
  requireDatabase();
  [ann, eve] = [await student(), await student()];
});
afterAll(() => deleteRowsOf(made));

const saved = async (user = ann) =>
  (await withOwner((c) => c.query("SELECT 1 FROM attempts WHERE user_id = $1", [user.userId]))).rowCount ?? 0;
// Ten tries in five minutes is the limit, and these tests make more.
const freshLimit = () => withOwner((c) => c.query("DELETE FROM usage_counters WHERE user_id = ANY ($1::text[])", [made.map((u) => u.userId)]));

let nextId = 50_000;

// A 2026-07-28 tools/call whose client DOES (or doesn't) declare elicitation,
// with optional retry fields at the top level of params, where the spec puts them.
async function call(
  tool: string,
  args: Args,
  opts: { elicitation?: boolean; requestState?: string; inputResponses?: Record<string, unknown> } = {},
): Promise<{ result?: any; error?: any }> {
  const params: Record<string, unknown> = {
    name: tool,
    arguments: args,
    _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": opts.elicitation ? { elicitation: { form: {} } } : {},
      "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
    },
  };
  if (opts.requestState !== undefined) params.requestState = opts.requestState;
  if (opts.inputResponses !== undefined) params.inputResponses = opts.inputResponses;
  const req = new Request("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...authHeader(),
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": tool,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params }),
  });
  return readReply(await exports.default.fetch(req)) as Promise<{ result?: any; error?: any }>;
}

const accept = (text: string) => ({ [CONFIRM_INPUT_KEY]: { action: "accept", content: { confirm_text: text } } });

// The form's first round: returns the sealed state.
async function askWithForm(tool: string, args: Args): Promise<string> {
  const reply = await call(tool, args, { elicitation: true });
  expect(reply.result?.resultType).toBe("input_required");
  return reply.result.requestState as string;
}

// The refusal the SDK gives a state that fails the codec's checks.
function expectBadState(reply: { result?: any; error?: any }): void {
  expect(reply.result).toBeUndefined();
  expect(reply.error).toMatchObject({ code: -32602, message: "Invalid or expired requestState" });
}

async function mintAs(user: TestUser, payload: ConfirmPayload, ttlSeconds: number): Promise<string> {
  const codec = createRequestStateCodec<ConfirmPayload>({
    key: env.CONFIRM_STATE_KEY,
    ttlSeconds,
    bind: () => ["slate.confirm.v1", user.orgId, user.userId, "tools/call"].join("\u0000"),
  });
  return codec.mint(payload, {} as never);
}
const refusalOf = (reply: { result?: { _meta?: Record<string, unknown> } }) => reply.result?._meta?.[REFUSAL_META_KEY];
const retry = (state: string, text: string) => call(TOOL, {}, { elicitation: true, requestState: state, inputResponses: accept(text) });

describe("a client with elicitation (input_required + requestState)", () => {
  beforeAll(freshLimit);

  it("asks with a form that says what will happen and wants only a typed word", async () => {
    useToken(ann.token);
    const reply = await call(TOOL, {}, { elicitation: true });
    const form = reply.result.inputRequests[CONFIRM_INPUT_KEY];
    expect(form.params.mode).toBe("form");
    expect(form.params.message).toContain("permanently deletes everything Slate saved about your studies");
    expect(Object.keys(form.params.requestedSchema.properties)).toEqual(["confirm_text"]);
    expect(await saved()).toBe(1);
  });

  it("refuses a state that was changed, has expired, or belongs to someone else", async () => {
    useToken(ann.token);
    const state = await askWithForm(TOOL, {});
    const [v, body, mac] = state.split(".");
    expectBadState(await retry(`${v}.${body!.slice(0, 10)}${body![10] === "A" ? "B" : "A"}${body!.slice(11)}.${mac}`, "DELETE"));

    const old = await mintAs(ann, { v: 1, tool: TOOL, args: await argsDigest({}), n: crypto.randomUUID() }, 1);
    await new Promise((r) => setTimeout(r, 2_500));
    expectBadState(await retry(old, "DELETE"));

    useToken(eve.token);
    expectBadState(await retry(state, "DELETE"));
    expect(await saved()).toBe(1);
    expect(await saved(eve)).toBe(1);
  });

  it("refuses changed arguments, another tool's state, the wrong word and a decline", async () => {
    useToken(ann.token);
    const state = await askWithForm(TOOL, {});
    const changed = await mintAs(ann, { v: 1, tool: TOOL, args: await argsDigest({ other: 1 }), n: crypto.randomUUID() }, 300);
    expect(refusalOf(await retry(changed, "DELETE"))).toBe("args_changed");
    const other = await mintAs(ann, { v: 1, tool: "another_tool", args: await argsDigest({}), n: crypto.randomUUID() }, 300);
    expect(refusalOf(await retry(other, "DELETE"))).toBe("wrong_tool");
    expect(refusalOf(await retry(state, "yes"))).toBe("word_mismatch");
    for (const action of ["decline", "cancel"]) {
      const reply = await call(TOOL, {}, { elicitation: true, requestState: state, inputResponses: { [CONFIRM_INPUT_KEY]: { action } } });
      expect(refusalOf(reply)).toBe("declined");
    }
    expect(await saved()).toBe(1);
  });

  it("runs once when the person types the word", async () => {
    await freshLimit();
    const bob = await student();
    useToken(bob.token);
    const state = await askWithForm(TOOL, {});
    expect((await retry(state, "delete")).result.structuredContent).toEqual({ deleted: 1 });
    expect(await saved(bob)).toBe(0);

    // New work, then the same answer again: it was already used.
    await addAttempt(bob, { slo: "slo-new", marks: 1 });
    expect(refusalOf(await retry(state, "DELETE"))).toBe("already_used");
    expect(await saved(bob)).toBe(1);
  });
});

describe("a client without elicitation (two calls with a short code)", () => {
  beforeAll(freshLimit);

  async function code(): Promise<string> {
    const reply = await call(TOOL, {});
    expect(reply.result.content[0].text).toContain("Nothing has changed yet.");
    return confirmationOf(reply.result)!.token;
  }
  const use = (token: string, word = "DELETE") => call(TOOL, { confirmation_token: token, confirm_text: word });

  it("refuses a wrong, foreign or expired code, and a wrong word", async () => {
    useToken(ann.token);
    const token = await code();
    expect(token).toMatch(/^[A-HJKMNP-TV-Z2-9]{4}-[A-HJKMNP-TV-Z2-9]{4}$/);
    const last = token.at(-1) === "A" ? "B" : "A";
    expect(refusalOf(await use(token.slice(0, -1) + last))).toBe("token_invalid");
    expect(refusalOf(await use(token, "ok"))).toBe("word_mismatch");

    useToken(eve.token);
    expect(refusalOf(await use(token))).toBe("token_invalid");

    await withOwner((c) => c.query("UPDATE confirmations SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [ann.userId]));
    useToken(ann.token);
    expect(refusalOf(await use(token))).toBe("expired");
    expect(await saved()).toBe(1);
  });

  it("lets only one of two parallel uses of a code win", async () => {
    const bob = await student();
    useToken(bob.token);
    const token = await code();
    const again = [` "${token.toLowerCase()}" `, ` "DELETE." `] as const;
    const replies = await Promise.all([use(...again), use(...again)]);
    expect(replies.filter((r) => r.result?.structuredContent !== undefined).length).toBe(1);
    expect(await saved(bob)).toBe(0);
  });

  it("stops guessing after ten tries", async () => {
    const bob = await student();
    useToken(bob.token);
    let text = "";
    // The limit counts in fixed five-minute windows and a call can be slow, so
    // one window may end part way. Within 21 tries, one window holds eleven.
    for (let i = 0; i < 21 && !text.includes("reached the limit"); i++) text = (await use("AAAA-AAAA")).result.content[0].text;
    expect(text).toContain("reached the limit of 10 confirmation attempts");
  }, 400_000);
});

describe("short codes", () => {
  it("normalise case, spaces, dashes and quotes, and reject look-alike letters", () => {
    expect(normaliseCode(' "k7qm - 4xpr" ')).toBe("K7QM4XPR");
    expect(normaliseCode("K7QM-4XP")).toBeNull(); // too short
    expect(normaliseCode("K7QM-4XP0")).toBeNull(); // 0 is not in the alphabet
  });
});

// Nobody should confirm less than they lose (src/tools/delete-my-data.ts).
describe("what delete_my_data says before it deletes", () => {
  it("names everything it removes, and that it is all or nothing", async () => {
    await freshLimit();
    const text = JSON.stringify((await call(TOOL, {})).result);
    for (const part of ["attempts and marks", "answers you wrote", "short test results", "drawings", "part, subjects and exam date", "can't be deleted on its own", "plan and payments stay"]) expect(text).toContain(part);
  });
});
