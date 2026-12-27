import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { redact } from "../src/redact";
import { safeDbErrorFields, databaseUnavailable } from "../src/tools/errors";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";

// No secret appears in a response, an error or a log line.
// Each test causes a failure that is likely to carry a secret (a bad
// token, a database error quoting a connection string), captures
// every log line, and checks nothing secret-shaped got through.

const SECRET_SHAPES = [
  /postgres(ql)?:\/\/[^\s:]+:[^\s@]+@/i, // a connection string with a password
  /\bnpg_[A-Za-z0-9]{8,}/, // a Neon password
  /whsec_[A-Za-z0-9+/=]{16,}/, // a webhook signing secret
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, // a JWT
  /-----BEGIN/, // a private key
];

let logs: string[] = [];
beforeEach(() => {
  logs = [];
  for (const level of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => {
      logs.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
    });
  }
});
afterEach(() => vi.restoreAllMocks());

// The Worker's own secrets, as the tests configure them (vitest.config.ts).
const workerSecrets = () => [env.BETTER_AUTH_SECRET, env.CONFIRM_STATE_KEY, env.GOOGLE_CLIENT_SECRET].filter((s): s is string => typeof s === "string" && s.length > 0);

function expectClean(text: string, extra: string[] = []): void {
  for (const shape of SECRET_SHAPES) expect(text, String(shape)).not.toMatch(shape);
  for (const s of [...workerSecrets(), ...extra]) expect(text.includes(s), "a known secret value").toBe(false);
}

let admin: TestUser;
beforeAll(async () => {
  admin = await createTestUser();
});

describe("no secret in responses, errors or logs", () => {
  it("a forged or expired token is refused without echoing it", async () => {
    const forged = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyX2V2aWwiLCJleHAiOjF9.c2lnbmF0dXJlLW5vdC12YWxpZC1hdC1hbGw";
    const res = await exports.default.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${forged}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
    expect(res.status).toBe(401);
    const body = await res.text();
    const headers = JSON.stringify([...res.headers]);
    expectClean(body + headers + logs.join("\n"), [forged]);
  });

  it("a database error that quotes a connection string is logged redacted, and the model gets a plain sentence", () => {
    const leaky = new Error("connect ECONNREFUSED postgresql://slate_app:npg_SuperSecret123@ep-x.aws.neon.tech/slate (password=hunter2)");
    const result = databaseUnavailable("my_progress", leaky);
    expect(result.content[0]!.text).toBe("Slate's records didn't respond just now. Nothing was changed. Try my_progress again in a moment.");
    expectClean(JSON.stringify(result) + logs.join("\n"), ["npg_SuperSecret123", "hunter2"]);
    expect(logs.join("\n")).toContain("<connection-string>");
  });

  it("a Postgres error logs its code, never the failing row", () => {
    const pgError = Object.assign(new Error('duplicate key value violates unique constraint "attempts_pkey"'), {
      code: "23505",
      detail: "Key (org_id, user_id)=(org_1, user_1) already exists.",
      table: "attempts",
    });
    const fields = safeDbErrorFields(pgError);
    expect(fields).toEqual({ sqlstate: "23505", table: "attempts" });
  });

  it("tool results and log lines of normal calls hold no Worker secret", async () => {
    useToken(admin.token);
    const results = [
      await callTool("my_progress", {}),
      await callTool("delete_my_data", { confirmation_token: "v1.bad.token", confirm_text: "DELETE" }),
    ];
    expectClean(JSON.stringify(results) + logs.join("\n"));
  }, 120_000);
});

describe("redact()", () => {
  it.each([
    ["postgresql://u:p4ss@host.neon.tech/db", "<connection-string>"],
    ["Authorization: Bearer abcdefghijklmnop", "Bearer <token>"],
    ["key whsec_MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0", "<whsec-secret>"],
    ["password=hunter2 failed", "password=<redacted>"],
    ["user buyer@private.example not found", "<email>"],
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXZhbHVl", "<jwt>"],
  ])("scrubs %s", (input, expected) => {
    const out = redact(input);
    expect(out).toContain(expected);
    expectClean(out);
  });

  it("caps a long message", () => {
    expect(redact("x ".repeat(400)).length).toBeLessThanOrEqual(301);
  });
});
