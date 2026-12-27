import {
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  type InputRequiredResult,
  type RequestStateCodec,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db/tenant";
import { getTenant } from "./tenant";
import { toolError, type ToolError } from "./tools/errors";
import { rateLimit } from "./tools/rate-limit";

// A destructive or irreversible tool asks the
// person first, and the server (not the model, not the client) checks the answer.
//
// HOW IT WORKS (spec: client/elicitation and basic/patterns/mrtr, 2026-07-28)
//
// Call 1 changes nothing. It answers with one of two things:
//   - a client that declared elicitation gets `input_required`: a form asking
//     the person to type a word (the email of the person to remove) plus a sealed
//     `requestState`. The client shows the form and retries the same call with
//     the answer in `inputResponses` and the state echoed back.
//   - any other client gets a plain "Nothing has changed yet" result with a
//     short `confirmation_token` code like K7QM-4XPR. The model asks the
//     person, then calls again with the same arguments, the code and
//     `confirm_text`.
//
// WHY A SHORT CODE IN THE FALLBACK (found live in ChatGPT, 12 December 2026)
// The fallback first handed the model the long sealed string the form path uses,
// and ChatGPT changed it on the way back. So the fallback keeps the pending
// confirmation on our side (the confirmations table, under the caller's own org
// and user) and gives the model a 9-character code. It is bound to this person,
// the tool and a digest of its arguments, lasts five minutes and works once.
// Call 2 runs the action only if every check below passes.
//
// WHO CHECKS WHAT
// The SDK's createRequestStateCodec seals the state with HMAC-SHA256 under the
// CONFIRM_STATE_KEY Worker secret and, on the way back, checks (fail-closed,
// constant-time): the MAC (tampered -> refused), the expiry (older than
// CONFIRM_TTL_SECONDS -> refused) and the bind tag (see confirmBind below ->
// another user, org or method is refused). For requestState the SDK runs
// that check BEFORE the tool handler (src/server.ts wires codec.verify in), and
// answers a failure with JSON-RPC -32602 "Invalid or expired requestState".
// The fallback token arrives as a tool argument, so we call the same verify.
//
// The codec can only bind what bind() returns, and bind() sees the request
// context, not the tool's name or arguments. So the payload carries those two,
// and checkPayload() compares them with THIS call: a confirmation for removing
// ann@ can't remove bob@.
//
// The codec signs, it does not encrypt: a client can read the payload. It
// holds a tool name, a SHA-256 digest of the arguments and a random nonce,
// nothing secret. The form asks only for a typed word, never a password, token
// or payment detail (the spec forbids those in form mode).
//
// ONE USE ONLY
// HMAC and expiry don't stop the same person replaying a confirmation within its
// five minutes (the spec says so). We do: each payload has a nonce, recorded in
// the confirmations table when the action runs, so a second use is refused.

// How long a confirmation stays usable. Long enough to read the form, short
// enough that an old one lying in a chat log is useless.
export const CONFIRM_TTL_SECONDS = 300;

// The key in inputRequests / inputResponses for our one form.
export const CONFIRM_INPUT_KEY = "confirm";

// The two optional inputs every confirming tool adds to its input schema, for
// clients without elicitation. They are left out of the argument digest.
export const confirmationInputs = {
  confirmation_token: z
    .string()
    .min(1)
    .max(2000)
    .optional()
    .describe(
      "Only on the second call, after the first call returned a confirmation request: the short code it returned (like K7QM-4XPR), sent with the same other arguments.",
    ),
  confirm_text: z
    .string()
    .max(200)
    .optional()
    .describe("Only on the second call: the exact word the person typed to confirm."),
};
export type ConfirmationInputs = { confirmation_token?: string; confirm_text?: string };

// The signed (readable, not secret) payload of a confirmation.
export const ConfirmPayloadSchema = z.object({
  v: z.literal(1),
  // The tool it confirms.
  tool: z.string(),
  // SHA-256 (hex) of the tool's arguments as canonical JSON, without the two
  // confirmation inputs.
  args: z.string().regex(/^[0-9a-f]{64}$/),
  // Random, so each confirmation can be used once.
  n: z.string().min(16).max(64),
});
export type ConfirmPayload = z.infer<typeof ConfirmPayloadSchema>;

// WHAT THE BIND TAG COVERS. The codec stores HMAC(key, "mcp.requestState.bind:"
// + this string), cut to 16 bytes, so none of it is readable on the wire. All
// three values come from the verified token and this request, never from input:
//   "slate.confirm.v1" a version, so a future format can't be confused with this one
//   orgId                  the org in the token      -> another org's state fails
//   userId                 the token's subject       -> another user's state fails
//   ctx.mcpReq.method      "tools/call"              -> state from another method fails
// "\u0000" separates them: no ID can contain it, so two different triples can
// never join into the same string.
export function confirmBind(ctx: Pick<ServerContext, "mcpReq">): string {
  const tenant = getTenant();
  return ["slate.confirm.v1", tenant.orgId, tenant.userId, ctx.mcpReq.method].join("\u0000");
}

// One codec per key. The key is a Worker secret, so it is the same in every
// isolate; rotating it (a new secret) makes every open confirmation fail
// closed, and the person simply confirms again.
let cached: { key: string; codec: RequestStateCodec<ConfirmPayload> } | undefined;
export function confirmCodec(): RequestStateCodec<ConfirmPayload> {
  const key = env.CONFIRM_STATE_KEY;
  if (typeof key !== "string" || new TextEncoder().encode(key).length < 32) {
    // The codec would throw a RangeError anyway; say what to do instead.
    throw new Error("CONFIRM_STATE_KEY is missing or shorter than 32 bytes. Set it in .dev.vars, or with `npx cf workers secrets update CONFIRM_STATE_KEY`.");
  }
  if (cached?.key !== key) {
    cached = { key, codec: createRequestStateCodec<ConfirmPayload>({ key, ttlSeconds: CONFIRM_TTL_SECONDS, bind: confirmBind }) };
  }
  return cached.codec;
}

// The hook src/server.ts gives the SDK as ServerOptions.requestState.verify.
// It returns the payload, which the handler then reads with
// ctx.mcpReq.requestState<ConfirmPayload>().
export function verifyRequestState(state: string, ctx: ServerContext): Promise<ConfirmPayload> {
  return confirmCodec().verify(state, ctx);
}

// JSON with keys sorted at every level, so the same arguments always give the
// same digest whatever order the client sent them in.
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function argsDigest(args: Record<string, unknown>): Promise<string> {
  const { confirmation_token: _t, confirm_text: _c, ...rest } = args;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(rest)));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// What a confirming tool tells this module.
export type ConfirmSpec = {
  // The tool's name, as registered.
  tool: string;
  // The tool's arguments as received (the confirmation inputs are ignored).
  args: Record<string, unknown>;
  // What the person must type, e.g. an email.
  word: string;
  // Exactly what will happen, in plain words. Shown in the form and in the
  // fallback answer.
  action: string;
};

// The outcome: go ahead, or return this result instead of acting.
export type ConfirmOutcome = { ok: true } | { ok: false; result: ToolError | InputRequiredResult };

// Did this request's client say it can show an elicitation form? On a
// 2026-07-28 request the capabilities travel in the per-request _meta
// envelope; `elicitation: {}` counts as form mode (spec). A 2025-era request
// has no envelope, so it gets the two-call fallback.
export function clientSupportsFormElicitation(ctx: Pick<ServerContext, "mcpReq">): boolean {
  const caps = (ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] as
    | { elicitation?: { form?: unknown; url?: unknown } }
    | undefined;
  const e = caps?.elicitation;
  if (!e || typeof e !== "object") return false;
  // {} is form; { url: {} } alone is URL mode only, which we don't use here.
  return "form" in e || !("url" in e);
}

// Can this client open a page for the person (URL mode)? Used only for paying.
export function clientSupportsUrlElicitation(ctx: Pick<ServerContext, "mcpReq">): boolean {
  const caps = (ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: { url?: unknown } } | undefined;
  const e = caps?.elicitation;
  return !!e && typeof e === "object" && "url" in e;
}

// Harmless differences are forgiven: spaces, case, and quotes or a full stop
// around the word ("DELETE", `delete`, DELETE.). Anything else is a mismatch.
function cleanTyped(text: string): string {
  return text.trim().replace(/^["'`]+|["'`.]+$/g, "").trim().toLowerCase();
}
function matches(typed: unknown, word: string): boolean {
  return typeof typed === "string" && cleanTyped(typed) === word.trim().toLowerCase();
}

// The short code's alphabet: no 0/O, 1/I/L or U, so it survives being read
// aloud, retyped or copied by a model. 30 letters, 8 of them: about 39 bits.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const CODE_LENGTH = 8;

function newCode(): string {
  let out = "";
  while (out.length < CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      // 240 = 8 x 30: bytes above it are skipped so every letter is equally likely.
      if (byte < 240 && out.length < CODE_LENGTH) out += CODE_ALPHABET[byte % 30];
    }
  }
  return out;
}
const showCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

// Spaces, quotes, dashes and case are dropped; what is left must be a code.
export function normaliseCode(text: string): string | null {
  const code = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== CODE_LENGTH || [...code].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return code;
}

// Why a confirmation was refused, as a short code for the audit log
// (src/audit.ts reads it from _meta). Never a value: not the code, not the word.
export const REFUSAL_META_KEY = "slate/refusal";
export type RefusalCode =
  | "token_invalid"
  | "expired"
  | "already_used"
  | "wrong_tool"
  | "args_changed"
  | "word_mismatch"
  | "declined"
  | "not_a_form_answer";

function nothingChanged(code: RefusalCode, text: string): ToolError {
  return { ...toolError(`Nothing was changed. ${text}`), _meta: { [REFUSAL_META_KEY]: code } } as ToolError;
}

// Every refusal ends the same way, so the model knows the next step.
const startOver = (tool: string) => `Ask the person whether they still want this; if so, call ${tool} again without confirmation_token to get a new code.`;

async function checkPayload(payload: ConfirmPayload | undefined, spec: ConfirmSpec): Promise<ToolError | null> {
  const parsed = ConfirmPayloadSchema.safeParse(payload);
  if (!parsed.success || parsed.data.tool !== spec.tool) {
    return nothingChanged("wrong_tool", `That confirmation was not for ${spec.tool}. ${startOver(spec.tool)}`);
  }
  if (parsed.data.args !== (await argsDigest(spec.args))) {
    return nothingChanged("args_changed", `The arguments are not the ones the person confirmed. ${startOver(spec.tool)}`);
  }
  return null;
}

// The confirmations table, always under the caller's own org and user, so a code
// given to anyone else is simply unknown. Rows are kept an hour past expiry, so a
// late retry hears "expired" and not "unknown".
type Found = { status: "unknown" | "used" | "expired" } | { status: "pending"; tool: string; args: string };

function store<T extends object>(sql: string, values: unknown[]): Promise<T[]> {
  const { orgId, userId } = getTenant();
  return forTenant({ orgId, userId }, async (c) => (await c.query<T>(sql, [orgId, userId, ...values])).rows);
}

async function storeCode(code: string, tool: string, args: string): Promise<void> {
  await store(
    `WITH old AS (DELETE FROM confirmations WHERE org_id = $1 AND user_id = $2 AND expires_at < now() - interval '1 hour')
     INSERT INTO confirmations (org_id, user_id, code, tool, args, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
    [code, tool, args, CONFIRM_TTL_SECONDS],
  );
}

async function lookUpCode(code: string): Promise<Found> {
  const [row] = await store<{ tool: string; args: string; used: boolean; expired: boolean }>(
    "SELECT tool, args, used, expires_at <= now() AS expired FROM confirmations WHERE org_id = $1 AND user_id = $2 AND code = $3",
    [code],
  );
  if (!row) return { status: "unknown" };
  if (row.used) return { status: "used" };
  if (row.expired) return { status: "expired" };
  return { status: "pending", tool: row.tool, args: row.args };
}

// Marks a code used; false if it already was. One statement, so two parallel
// calls can't both win.
async function redeemCode(code: string): Promise<boolean> {
  const rows = await store(
    "UPDATE confirmations SET used = true WHERE org_id = $1 AND user_id = $2 AND code = $3 AND NOT used AND expires_at > now() RETURNING code",
    [code],
  );
  return rows.length === 1;
}

// Records a form answer's nonce; false if it was used before.
async function useOnce(payload: ConfirmPayload): Promise<boolean> {
  const rows = await store(
    `INSERT INTO confirmations (org_id, user_id, code, tool, args, expires_at, used)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), true)
     ON CONFLICT DO NOTHING RETURNING code`,
    [payload.n, payload.tool, payload.args, CONFIRM_TTL_SECONDS],
  );
  return rows.length === 1;
}

// The first call: ask, and change nothing.
async function ask(ctx: ServerContext, spec: ConfirmSpec): Promise<ConfirmOutcome> {
  const digest = await argsDigest(spec.args);
  const minutes = CONFIRM_TTL_SECONDS / 60;

  if (clientSupportsFormElicitation(ctx)) {
    const payload: ConfirmPayload = { v: 1, tool: spec.tool, args: digest, n: crypto.randomUUID() };
    const sealed = await confirmCodec().mint(payload, ctx);
    return {
      ok: false,
      result: inputRequired({
        inputRequests: {
          [CONFIRM_INPUT_KEY]: inputRequired.elicit({
            mode: "form",
            message: `${spec.action} To go ahead, type ${spec.word} below. To stop, decline.`,
            requestedSchema: {
              type: "object",
              properties: {
                confirm_text: {
                  type: "string",
                  title: `Type ${spec.word} to confirm`,
                  description: `This confirms only this action, for the next ${minutes} minutes.`,
                  maxLength: 200,
                },
              },
              required: ["confirm_text"],
            },
          }),
        },
        requestState: sealed,
      }),
    };
  }

  const code = newCode();
  await storeCode(code, spec.tool, digest);
  return {
    ok: false,
    // Found in the ChatGPT eval: the person had already typed the word, but the
    // model read "ask the person" and stopped. So the text spells out the second
    // call, and says a word typed for this very action counts.
    result: toolError(
      `Nothing has changed yet. ${spec.action} ` +
        `The person must confirm by typing ${spec.word}; don't type it for them. ` +
        `If the person's own message that asked for this was just ${spec.word}, typed by them for this action, that is their confirmation: make the second call now, in this same reply. ` +
        `Otherwise show them the sentence above, ask them to type ${spec.word}, and make the second call when they do; if they don't, do nothing. ` +
        `The second call: ${spec.tool} within ${minutes} minutes with ${sameArgs(spec.args)} plus ` +
        `confirmation_token="${showCode(code)}" and confirm_text set to what they typed.`,
    ),
  };
}

// The arguments to send again, spelled out when they are short (an email) so the
// model can't get them wrong.
function sameArgs(args: Record<string, unknown>): string {
  const { confirmation_token: _t, confirm_text: _c, ...rest } = args;
  const json = JSON.stringify(rest);
  return json.length <= 300 ? `exactly these arguments ${json}` : "exactly the same arguments as this call";
}

// The one call every confirming tool makes after its scope and role
// checks and before it changes anything.
export async function confirm(ctx: ServerContext, spec: ConfirmSpec, inputs: ConfirmationInputs): Promise<ConfirmOutcome> {
  // Every call that brings a confirmation back counts, so the
  // word can't be guessed by trying many times.
  const state = ctx.mcpReq.requestState<ConfirmPayload>();
  if (state !== undefined || inputs.confirmation_token !== undefined) {
    const limited = await rateLimit("confirm", spec.tool);
    if (limited) return { ok: false, result: limited };
  }

  // 1. A retry after the form. The SDK has already verified the state (MAC,
  //    expiry, bind) and handed us its payload.
  if (state !== undefined) {
    const wrong = await checkPayload(state, spec);
    if (wrong) return { ok: false, result: wrong };

    const answer = inputResponse(ctx.mcpReq.inputResponses, CONFIRM_INPUT_KEY);
    if (answer.kind === "missing") return ask(ctx, spec); // no answer yet: ask again
    if (answer.kind !== "elicit") return { ok: false, result: nothingChanged("not_a_form_answer", "The confirmation answer was not a form answer.") };
    if (answer.action !== "accept") {
      return {
        ok: false,
        result: nothingChanged("declined", `The person ${answer.action === "decline" ? "declined" : "cancelled"}, so ${spec.tool} did not run.`),
      };
    }
    if (!matches(answer.content?.confirm_text, spec.word)) {
      return { ok: false, result: nothingChanged("word_mismatch", `What was typed did not match ${spec.word}. ${startOver(spec.tool)}`) };
    }
    if (!(await useOnce(state))) return { ok: false, result: nothingChanged("already_used", `That confirmation was already used. Each one works once. ${startOver(spec.tool)}`) };
    return { ok: true };
  }

  // 2. The second call of the fallback: the short code came back as an
  //    argument.
  if (inputs.confirmation_token !== undefined) {
    const code = normaliseCode(inputs.confirmation_token);
    const found: Found = code ? await lookUpCode(code) : { status: "unknown" };
    if (found.status === "unknown") {
      return {
        ok: false,
        result: nothingChanged("token_invalid", `That confirmation_token is not one this server gave you for this account. ${startOver(spec.tool)}`),
      };
    }
    if (found.status === "expired") {
      return {
        ok: false,
        result: nothingChanged("expired", `That confirmation_token is more than ${CONFIRM_TTL_SECONDS / 60} minutes old. ${startOver(spec.tool)}`),
      };
    }
    if (found.status === "used") {
      return { ok: false, result: nothingChanged("already_used", `That confirmation_token was already used. Each one works once. ${startOver(spec.tool)}`) };
    }
    if (found.status !== "pending") throw new Error("unreachable: every other status returned above");
    const wrong = await checkPayload({ v: 1, tool: found.tool, args: found.args, n: "code-not-a-nonce" }, spec);
    if (wrong) return { ok: false, result: wrong };
    if (!matches(inputs.confirm_text, spec.word)) {
      return {
        ok: false,
        result: nothingChanged("word_mismatch", `confirm_text must be what the person typed, and it must be ${spec.word}. ${startOver(spec.tool)}`),
      };
    }
    if (!(await redeemCode(code!))) {
      return { ok: false, result: nothingChanged("already_used", `That confirmation_token was already used. Each one works once. ${startOver(spec.tool)}`) };
    }
    return { ok: true };
  }

  // 3. The first call (or a retry whose state went missing): ask.
  return ask(ctx, spec);
}
