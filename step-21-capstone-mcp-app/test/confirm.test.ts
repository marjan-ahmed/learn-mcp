import { createRequestStateCodec } from "@modelcontextprotocol/server";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { argsDigest, CONFIRM_INPUT_KEY, normaliseCode, REFUSAL_META_KEY, type ConfirmPayload } from "../src/confirm";
import { userState, type UserState } from "../src/state/user-state";
import type { TenantContext } from "../src/tenant";
import { createTestUser, type TestUser } from "./auth";
import { authHeader, confirmationOf, readReply, useToken, type Args } from "./mcp";

// Step 16, risk R2: the confirmation a destructive tool asks for, and every way
// a retry is refused. Most tests use clear_draft, because a draft lives in the
// user's Durable Object and needs no database; remove_member (D1 only) covers
// a confirmation used for different arguments or a different tool.

const tenantOf = (user: TestUser): TenantContext => ({
  orgId: user.orgId,
  userId: user.userId,
  role: "member",
  tier: "shared",
  databaseBinding: "HYPERDRIVE",
  requestId: "test",
});

// Puts lines in the user's draft directly, so no product lookup is needed.
async function giveDraft(user: TestUser, lines = 2): Promise<string> {
  const state = userState(tenantOf(user));
  await state.addToDraft(null, Array.from({ length: lines }, (_, i) => ({ productId: i + 1, quantity: 1 })));
  return (await state.getDraft())!.draftId;
}
const draftLines = async (user: TestUser): Promise<number> => (await userState(tenantOf(user)).getDraft())?.lines.length ?? 0;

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

// Mints a state the way the server does, with the test key, for a given user,
// so a test can make one that has already expired.
async function mintAs(user: TestUser, payload: ConfirmPayload, ttlSeconds: number): Promise<string> {
  const codec = createRequestStateCodec<ConfirmPayload>({
    key: env.CONFIRM_STATE_KEY,
    ttlSeconds,
    bind: () => ["stockroom.confirm.v1", user.orgId, user.userId, "tools/call"].join("\u0000"),
  });
  return codec.mint(payload, {} as never);
}

describe("a client with elicitation (input_required + requestState)", () => {
  it("asks with a form that says what will happen and wants only a typed word", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user, 3);

    const reply = await call("clear_draft", {}, { elicitation: true });
    expect(reply.result.resultType).toBe("input_required");
    expect(typeof reply.result.requestState).toBe("string");
    const form = reply.result.inputRequests[CONFIRM_INPUT_KEY];
    expect(form.method).toBe("elicitation/create");
    expect(form.params.mode).toBe("form");
    expect(form.params.message).toContain("deletes your whole draft order (3 product lines)");
    expect(form.params.message).toContain("type CLEAR");
    // One text field, and nothing that asks for a secret.
    expect(Object.keys(form.params.requestedSchema.properties)).toEqual(["confirm_text"]);
    expect(JSON.stringify(form.params)).not.toMatch(/password|token|card|cvv|iban|secret/i);
    // Asking changed nothing.
    expect(await draftLines(user)).toBe(3);
  });

  it("runs the action when the person types the word", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user, 2);
    const state = await askWithForm("clear_draft", {});

    const done = await call("clear_draft", {}, { elicitation: true, requestState: state, inputResponses: accept("clear") });
    expect(done.result.isError).toBeFalsy();
    expect(done.result.structuredContent).toEqual({ lines_removed: 2 });
    expect(await draftLines(user)).toBe(0);
  });

  it("asks again when the state is missing from the retry", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    await askWithForm("clear_draft", {});

    const again = await call("clear_draft", {}, { elicitation: true, inputResponses: accept("CLEAR") });
    expect(again.result.resultType).toBe("input_required");
    expect(await draftLines(user)).toBe(2);
  });

  it("refuses a state that was changed (tampered)", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    const state = await askWithForm("clear_draft", {});
    // Flip one character of the body: the MAC no longer matches.
    const [v, body, mac] = state.split(".");
    const flipped = body!.slice(0, 10) + (body![10] === "A" ? "B" : "A") + body!.slice(11);

    expectBadState(await call("clear_draft", {}, { elicitation: true, requestState: `${v}.${flipped}.${mac}`, inputResponses: accept("CLEAR") }));
    expect(await draftLines(user)).toBe(2);
  });

  it("refuses a state that has expired", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    const draftId = await giveDraft(user);
    // A real state for exactly this user, tool and draft, but valid for 1 second.
    const state = await mintAs(user, { v: 1, tool: "clear_draft", args: await argsDigest({ draft_id: draftId }), n: crypto.randomUUID() }, 1);
    await new Promise((r) => setTimeout(r, 2_500));

    expectBadState(await call("clear_draft", {}, { elicitation: true, requestState: state, inputResponses: accept("CLEAR") }));
    expect(await draftLines(user)).toBe(2);
  });

  it("refuses a state from another user of the same company", async () => {
    const ann = await createTestUser("member");
    const bob = await createTestUser("member", ann.orgId);
    useToken(ann.token);
    await giveDraft(ann);
    const annState = await askWithForm("clear_draft", {});

    useToken(bob.token);
    await giveDraft(bob);
    expectBadState(await call("clear_draft", {}, { elicitation: true, requestState: annState, inputResponses: accept("CLEAR") }));
    expect(await draftLines(bob)).toBe(2);
    expect(await draftLines(ann)).toBe(2);
  });

  it("refuses a state replayed by a user from another company", async () => {
    const ann = await createTestUser("admin");
    const eve = await createTestUser("admin"); // a different company
    useToken(ann.token);
    await giveDraft(ann);
    const annState = await askWithForm("clear_draft", {});

    useToken(eve.token);
    await giveDraft(eve);
    expectBadState(await call("clear_draft", {}, { elicitation: true, requestState: annState, inputResponses: accept("CLEAR") }));
    expect(await draftLines(eve)).toBe(2);
    expect(await draftLines(ann)).toBe(2);
  });

  it("refuses a confirmation for one member being used to remove another (changed arguments)", async () => {
    const admin = await createTestUser("admin");
    const ann = await createTestUser("member", admin.orgId);
    const bob = await createTestUser("member", admin.orgId);
    useToken(admin.token);
    const state = await askWithForm("remove_member", { email: `${ann.userId}@example.com` });

    const reply = await call("remove_member", { email: `${bob.userId}@example.com` }, { elicitation: true, requestState: state, inputResponses: accept(`${bob.userId}@example.com`) });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("not the ones the person confirmed");
    // Both are still members: their tokens still work.
    useToken(bob.token);
    expect((await call("list_my_companies", {})).result.isError).toBeFalsy();
  });

  it("refuses a confirmation made for another tool", async () => {
    const admin = await createTestUser("admin");
    const ann = await createTestUser("member", admin.orgId);
    useToken(admin.token);
    await giveDraft(admin);
    const draftState = await askWithForm("clear_draft", {});

    const reply = await call("remove_member", { email: `${ann.userId}@example.com` }, { elicitation: true, requestState: draftState, inputResponses: accept("CLEAR") });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("not for remove_member");
    useToken(ann.token);
    expect((await call("list_my_companies", {})).result.isError).toBeFalsy();
  });

  it("refuses the wrong word", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    const state = await askWithForm("clear_draft", {});

    const reply = await call("clear_draft", {}, { elicitation: true, requestState: state, inputResponses: accept("yes") });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("did not match CLEAR");
    expect(await draftLines(user)).toBe(2);
  });

  it("does nothing when the person declines or cancels", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    for (const action of ["decline", "cancel"] as const) {
      const state = await askWithForm("clear_draft", {});
      const reply = await call("clear_draft", {}, { elicitation: true, requestState: state, inputResponses: { [CONFIRM_INPUT_KEY]: { action } } });
      expect(reply.result.isError, action).toBe(true);
      expect(reply.result.content[0].text, action).toMatch(/declined|cancelled/);
    }
    expect(await draftLines(user)).toBe(2);
  });

  it("removes the member the admin confirmed", async () => {
    const admin = await createTestUser("admin");
    const ann = await createTestUser("member", admin.orgId);
    useToken(admin.token);
    const email = `${ann.userId}@example.com`;
    const state = await askWithForm("remove_member", { email });

    const reply = await call("remove_member", { email }, { elicitation: true, requestState: state, inputResponses: accept(email) });
    expect(reply.result.structuredContent).toEqual({ email, removed: true });
  });
});

// Step 16 (found live in ChatGPT): the fallback hands out a short code kept in
// the user's own Durable Object, not a long sealed string the model must copy.
const refusalOf = (result: { _meta?: Record<string, unknown> }) => result._meta?.[REFUSAL_META_KEY];

describe("a client without elicitation (two calls with a confirmation_token)", () => {
  async function firstCall(tool: string, args: Args): Promise<{ token: string; word: string }> {
    const reply = await call(tool, args);
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("Nothing has changed yet.");
    return confirmationOf(reply.result)!;
  }

  it("first returns a summary and a token, and changes nothing", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user, 3);
    const ask = await firstCall("clear_draft", {});
    expect(ask.word).toBe("CLEAR");
    // Short enough for any model to copy back: 4 + 4 characters from an
    // alphabet with no look-alikes.
    expect(ask.token).toMatch(/^[A-HJKMNP-TV-Z2-9]{4}-[A-HJKMNP-TV-Z2-9]{4}$/);
    expect(await draftLines(user)).toBe(3);
  });

  it("runs the action when the token and the word come back", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    const ask = await firstCall("clear_draft", {});
    const done = await call("clear_draft", { confirmation_token: ask.token, confirm_text: ask.word });
    expect(done.result.structuredContent).toEqual({ lines_removed: 2 });
  });

  it("asks again when the token is missing, even with a word", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    const reply = await call("clear_draft", { confirm_text: "CLEAR" });
    expect(confirmationOf(reply.result)).toBeDefined();
    expect(await draftLines(user)).toBe(2);
  });

  it("refuses a changed token", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    const ask = await firstCall("clear_draft", {});
    const last = ask.token.at(-1) === "A" ? "B" : "A";
    const reply = await call("clear_draft", { confirmation_token: `${ask.token.slice(0, -1)}${last}`, confirm_text: "CLEAR" });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("not one this server gave you");
    expect(refusalOf(reply.result)).toBe("token_invalid");
    expect(await draftLines(user)).toBe(2);
  });

  it("refuses an old-style long sealed token too, saying what to do next", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    const draftId = await giveDraft(user);
    const sealed = await mintAs(user, { v: 1, tool: "clear_draft", args: await argsDigest({ draft_id: draftId }), n: crypto.randomUUID() }, 300);
    const reply = await call("clear_draft", { confirmation_token: sealed, confirm_text: "CLEAR" });
    expect(refusalOf(reply.result)).toBe("token_invalid");
    expect(reply.result.content[0].text).toContain("without confirmation_token to get a new code");
    expect(await draftLines(user)).toBe(2);
  });

  it("accepts the code and the word with harmless differences (case, spaces, quotes, a full stop)", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    const ask = await firstCall("clear_draft", {});
    const sloppy = ` "${ask.token.toLowerCase().replace("-", " - ")}" `;
    const done = await call("clear_draft", { confirmation_token: sloppy, confirm_text: ' "clear." ' });
    expect(done.result.structuredContent).toEqual({ lines_removed: 2 });
  });

  it("refuses a code the second time (one use)", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    const ask = await firstCall("clear_draft", {});
    await call("clear_draft", { confirmation_token: ask.token, confirm_text: "CLEAR" });
    await giveDraft(user);
    const again = await call("clear_draft", { confirmation_token: ask.token, confirm_text: "CLEAR" });
    expect(refusalOf(again.result)).toBe("already_used");
    expect(await draftLines(user)).toBe(2);
  });

  it("refuses a code from another user of the same company", async () => {
    const ann = await createTestUser("admin");
    useToken(ann.token);
    await giveDraft(ann);
    const ask = await firstCall("clear_draft", {});
    const bob = await createTestUser("member", ann.orgId);
    useToken(bob.token);
    await giveDraft(bob);
    const reply = await call("clear_draft", { confirmation_token: ask.token, confirm_text: "CLEAR" });
    expect(refusalOf(reply.result)).toBe("token_invalid");
    expect(await draftLines(bob)).toBe(2);
  });

  it("refuses an expired token", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    const draftId = await giveDraft(user);
    // A code stored as if it had been issued six minutes ago.
    await runInDurableObject(userState(tenantOf(user)), async (state: UserState) =>
      state.storeConfirmation("ABCD2345", "clear_draft", await argsDigest({ draft_id: draftId }), Date.now() - 60_000),
    );
    const reply = await call("clear_draft", { confirmation_token: "ABCD-2345", confirm_text: "CLEAR" });
    expect(reply.result.content[0].text).toContain("more than 5 minutes old");
    expect(refusalOf(reply.result)).toBe("expired");
    expect(await draftLines(user)).toBe(2);
  });

  it("refuses a token replayed by a user from another company", async () => {
    const ann = await createTestUser("admin");
    const eve = await createTestUser("admin");
    useToken(ann.token);
    await giveDraft(ann);
    const ask = await firstCall("clear_draft", {});

    useToken(eve.token);
    await giveDraft(eve);
    const reply = await call("clear_draft", { confirmation_token: ask.token, confirm_text: "CLEAR" });
    expect(refusalOf(reply.result)).toBe("token_invalid");
    expect(await draftLines(eve)).toBe(2);
  });

  it("refuses the wrong word", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    const ask = await firstCall("clear_draft", {});
    const reply = await call("clear_draft", { confirmation_token: ask.token, confirm_text: "ok" });
    expect(reply.result.content[0].text).toContain("must be CLEAR");
    expect(refusalOf(reply.result)).toBe("word_mismatch");
    expect(await draftLines(user)).toBe(2);
  });

  it("refuses a token for a draft that was replaced since (changed arguments)", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    const ask = await firstCall("clear_draft", {});
    // A new draft is started before the confirmation comes back.
    await userState(tenantOf(user)).clearDraft();
    await giveDraft(user, 4);
    const reply = await call("clear_draft", { confirmation_token: ask.token, confirm_text: "CLEAR" });
    expect(reply.result.content[0].text).toContain("not the ones the person confirmed");
    expect(refusalOf(reply.result)).toBe("args_changed");
    expect(await draftLines(user)).toBe(4);
  });

  it("gives a 2025-era request (no per-request capabilities) the two-call fallback", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await giveDraft(user);
    const { legacyCall } = await import("./mcp");
    const reply = await readReply(await exports.default.fetch(legacyCall("clear_draft", {}, nextId++)));
    expect(confirmationOf(reply.result!)).toBeDefined();
    expect(await draftLines(user)).toBe(2);
  });
});

describe("short codes", () => {
  it("normalise case, spaces, dashes and quotes, and reject look-alike letters", () => {
    expect(normaliseCode(' "k7qm - 4xpr" ')).toBe("K7QM4XPR");
    expect(normaliseCode("K7QM-4XP")).toBeNull(); // too short
    expect(normaliseCode("K7QM-4XP0")).toBeNull(); // 0 is not in the alphabet
    expect(normaliseCode("v1.eyJhbGciOi.sig")).toBeNull();
  });
});

describe("one use only", () => {
  it("records a confirmation and refuses it the second time", async () => {
    const user = await createTestUser("member");
    await runInDurableObject(userState(tenantOf(user)), (state: UserState) => {
      expect(state.useConfirmation("nonce-aaaaaaaaaaaaaaaa", 10_000, 1_000)).toBe(true);
      expect(state.useConfirmation("nonce-aaaaaaaaaaaaaaaa", 10_000, 2_000)).toBe(false);
      // Once expired it is dropped; by then the codec refuses it anyway.
      expect(state.useConfirmation("nonce-aaaaaaaaaaaaaaaa", 20_000, 10_000)).toBe(true);
    });
  });
});
