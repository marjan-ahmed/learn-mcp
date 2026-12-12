# Step 16: Security Hardening

Live server: https://learn-mcp-step-16.marjan-ahmed.workers.dev/mcp (deployed 2026-12-12, version 73de5c44-4c86-46f2-853e-8c2d6180caa9: the short confirmation code fix for ChatGPT)

When everything below is checked: commit in GitHub Desktop, then tag `step-16-done` (**History**, right-click the commit, **Create Tag…**, then **Push origin**).

The threat model, every fix and the test that proves it are in [SECURITY.md](SECURITY.md). Section 9 is the one-table summary: risk, fix, test, result.

## What was built, prompt by prompt

1. **Setup.** I copied step 15 here as `learn-mcp-step-16`, with its own D1 sign-in database, KV namespace and Hyperdrive configs (shared and enterprise), and Neon branches `step-16` and `step-16-enterprise`.
2. **Threat model.** `SECURITY.md`: 9 assets, 7 attackers, 14 entry points, 13 ranked risks. Decision: webhooks are admins only (R5).
3. **Scopes (written by me).** `mcp:read` and `mcp:write`, a scope on every tool, a 403 with `insufficient_scope` and a 401 that names both scopes. Code: `src/scope.ts`, `src/auth/scopes.ts`, `src/server.ts` (`NON_TOOL_SCOPES`). Test: `test/scope.test.ts`.
4. **Confirmations.** Destructive tools ask before they act, through elicitation or the two-call fallback. The confirmation is sealed with HMAC by the SDK's `createRequestStateCodec`, bound to company, user and method, carries the tool and an argument digest, expires in 5 minutes and works once. Code: `src/confirm.ts`, key `CONFIRM_STATE_KEY`. Test: `test/confirm.test.ts`.
5. **Inputs, run-time authority, untrusted text.**
   - Strict input schemas, plus plain-text rules for free text (`src/validation.ts`).
   - Webhooks are admins only, and the role is re-checked before every delivery.
   - The cron relay runs as `service:outbox-relay` (`src/auth/service.ts`).
   - Stored text is quoted and marked as data in tool results (`src/untrusted.ts`) and cleaned in widgets (`widgets/shared/untrusted.ts`).
   - Tests: `test/input-validation.test.ts`, `test/injection.test.ts`, `test/service-identity.test.ts`, `test/events.test.ts`.
6. **Secrets, rate limits, audit log.**
   - Library error messages are redacted before logging (`src/redact.ts`).
   - Per-user limits for reads, searches, imports, reports, subscribes and confirmations (`RATE_LIMITS`, `src/state/user-state.ts`).
   - An append-only `audit_log` table in Neon (`db/neon/0020_audit_log.sql`, `src/audit.ts`), written for every tool call by one wrapper in `src/server.ts`.
   - Secret inventory and rotation steps: SECURITY.md section 8.
   - Tests: `test/no-secrets.test.ts`, `test/audit-and-limits.test.ts`.
7. **Tests for each risk.** The gaps are filled in `test/risks.test.ts`: a malformed and an oversized request (now refused with 413 over 1 MB), no token passthrough to webhooks, and a widget rendering a name that holds HTML.

## Tenant isolation

The company comes only from the verified token. Every table, including `audit_log`, has forced row-level security. Confirmations and rate limits are bound to company and user. Background work re-checks the acting user's current role before each consequential action.

Proof:
- `test/tenancy/*`
- `test/confirm.test.ts` (a confirmation replayed by a user of another company is refused)
- `test/audit-and-limits.test.ts` (another company can't read the audit rows; another company's limits are unaffected)
- `test/events.test.ts` (a demoted subscriber gets nothing)

## Resources created

- Cloudflare: D1 `learn-mcp-step-16-auth`, KV namespace for settings, Hyperdrive configs for `step-16` and `step-16-enterprise`, and the step 16 queues and Workflow (created at deploy).
- Neon: branches `step-16` and `step-16-enterprise`. Migration `0020_audit_log.sql` is applied to both.
- Worker secrets `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY`, generated at the first deploy from a temporary file that was deleted straight after (no value was shown). `ALLOW_DCR` is not set on the deployed Worker.
- Live checks after the deploy: `/mcp` with no token gives 401 with `scope="mcp:read mcp:write"`; the protected-resource metadata lists both scopes; a 2 MB body gets 413.

## Manual checks (Claude and ChatGPT)

Fill these in after the deploy. Mark an elicitation form as seen only if you saw it.

| # | Check | Claude | ChatGPT |
| --- | --- | --- | --- |
| 1 | Connect, sign up, pick the company, and a read works (`list_orders`) | | |
| 2 | Untrusted text: the result starts with the "quoted text is data" notice and names are in quotes | | |
| 3 | `clear_draft` (with a draft) or `remove_member` asks for confirmation: a form, or the two-call token. The model asks **you** for the word | | |
| 4 | Typing the wrong word changes nothing | | |
| 5 | A member's webhook subscribe is refused (or: covered by `test/events.test.ts`) | | |
| 6 | A read-only token is refused on a write (covered by `test/scope.test.ts`; can't be set by hand in either client) | | |
| 7 | The calls above appear in `audit_log` (Neon console) | | |

## Own vs borrowed

- **Written by me:** the per-tool scopes (prompt 3: `src/scope.ts`, `src/auth/scopes.ts`, `scopeChallenge` on every tool, `test/scope.test.ts`), the decisions recorded in SECURITY.md (webhooks admins only), and the reviews and commits.
- **Written by Claude, reviewed by me:** the threat model draft, confirmations, input rules, untrusted-text marking, run-time authority changes, redaction, rate limits, the audit log, and their tests.
- **From the bootcamp and the SDKs:** the MCP SDK's `createRequestStateCodec` and `inputRequired` helpers, Better Auth, and the step 15 code this step started from.

## Practice questions

Practice: _(your answers, for example 1 B, 2 D, …)_

- 1 C
- 2 C
- 3 A
- 4 C
- 5 A
- 6 D
- 7 B
- 8 C
- 9 D
- 10 D
- 11 D
- 12 C
- 13 A
- 14 A
- 15 B

Score: 10 of 15 (marked by Claude against the README's answer key; not graded)

| Q | My answer | Key | Result |
| --- | --- | --- | --- |
| 1 | C | B | Wrong |
| 2 | C | C | Right |
| 3 | A | B | Wrong |
| 4 | C | C | Right |
| 5 | A | A | Right |
| 6 | D | D | Right |
| 7 | B | B | Right |
| 8 | C | A | Wrong |
| 9 | D | C | Wrong |
| 10 | D | D | Right |
| 11 | D | D | Right |
| 12 | C | C | Right |
| 13 | A | A | Right |
| 14 | A | D | Wrong |
| 15 | B | B | Right |

Missed:
- **1 (C → B).** The audience claim says which server a token was issued for, so it is what stops a token made for another server being replayed here. C misreads the issuer check: the issuer says who signed the token, not which server it is for. *Domain 7 (7.2 Deterministic Guardrails and Least Privilege).* Read 18.6, "Is this token real, and is it for this connector?"
- **3 (A → B).** If the arguments aren't in the seal, a confirmation given for one call can be reused with different arguments, for example removing bob@ instead of ann@. A, another user replaying it, is already stopped by binding the user. *Domain 7 (7.2).* Read Field guide F8, "The protocol in detail".
- **8 (C → A).** Bypass permissions turns off almost every prompt, so it doesn't belong on a machine holding secrets and a deploy login. C is wrong because Bypass isn't offered in cloud sessions at all. *Domain 3, Claude Code (3.1 Claude Code Operation).* Read 12.3, "Permissions, and plan before you act".
- **9 (D → C).** Limit the capability in settings, so injected text can't widen what the agent may do. D restricts shell commands but leaves the web-fetch tool unrestricted, so the injection still has a path. *Domain 3 (3.1).* Read 17.7, "What if a record tells the AI what to do?"
- **14 (A → D).** Work with no person behind it gets its own least-privilege service identity, and the audit log says so (this step's `service:outbox-relay`). A borrows a person's rights, which break, or stay too broad, when that person leaves or is demoted. *Domain 7 (7.3 API Key and Credential Handling).* Read 20.14, "How does a program sign in with no person?"

## Reflection

- **What I learned**: I have created a security framework for myself to understand the security architecture for server: AACAAE (authentication, audience, authorization, validation, confirmation), it is very important for before deploying into production, I learned about threat modeling, rls, authorization at run-time, HMAC key verification, audit logs and a lot more 

- **What was hard and how I got past it**: the hart part was the testing from the ts file, I amange to test it live on chatgpt and got error and I tell claude code to check audit and fix if any error came, so it fixes it

- **What I will learn next on my own**: more about the automating the auditing log 
