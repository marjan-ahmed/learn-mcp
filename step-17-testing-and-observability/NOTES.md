# Step 17: Testing and Observability

Live server: https://learn-mcp-step-17.marjan-ahmed.workers.dev/mcp (deployed 2026-12-13, version fbf157cf-80e7-4d38-8344-f21dd140eaff)

## What was built

1. **Setup.** Step 16 copied here as `learn-mcp-step-17`, with its own D1 sign-in database, KV namespace, Hyperdrive configs and Neon branches.
2. **Test plan.** `TEST-PLAN.md`: what needs testing and what each kind of test catches.
3. **Vitest in the Workers runtime.** Unit and integration tests, including two-user tests that prove one user can't see the other's data.
4. **Evals.** 30 prompts in `evals/cases.json` and `npm run evals`. Results in `evals/results/`.
5. **Observability.** One JSON log line per tool call, Workers Logs and traces on, and custom spans around database, queue and Workflow calls. Where to look when something breaks: `OBSERVABILITY.md`.
6. **Architecture.** `ARCHITECTURE.md` and `scripts/check-architecture.sh` (`npm run check:architecture`).
7. **CI.** `.github/workflows/step-17-ci.yml` runs the architecture check, the typecheck and the tests on every push.

## CI

Green run: https://github.com/marjan-ahmed/learn-mcp/actions/runs/49119001428 (2026-12-13).

The first run failed 7 of 504 tests because CI ran the migrations as a Postgres superuser. The workflow now sets the databases up like Neon, with an owner that is not a superuser. CI uses temporary Postgres containers and never connects to Neon.

## Eval results

- Choice only (which tool the model picks): 30 of 30 (`evals/results/2026-12-13-choice.md`).
- Live, read-only calls: 11 of 11 (`evals/results/2026-12-13-live.md`).
- Manual pass in Claude and ChatGPT: `evals/results/2026-12-13-manual.md`. Rows marked "to do" or "to confirm" are still open.

## Architecture check: the deliberate driver import

I added `import { Client } from "pg";` to the top of `src/tools/find-products.ts`, without committing it. The check printed:

```
R1b src/tools/find-products.ts:1: imports the database driver: import { Client } from "pg";
Architecture check failed. Each rule is explained in ARCHITECTURE.md.
```

It exited with code 1. After removing the line, it passed again.

The first run of the check also found a real problem: `add_policy_document` sent its own `BEGIN` inside the transaction `forTenant` had already opened. I fixed the code, not the rule.

## Tenant isolation

The company comes only from the verified token. Row-level security is forced on every business table, and the cross-tenant tests run in CI on every push.

## Practice questions

Score: 11 of 15

| Q | Mine | Right | Result |
| --- | --- | --- | --- |
| 1 | B | B | ✅ |
| 2 | C | C | ✅ |
| 3 | B | B | ✅ |
| 4 | D | D | ✅ |
| 5 | C | A | ❌ |
| 6 | D | D | ✅ |
| 7 | D | C | ❌ |
| 8 | A | A | ✅ |
| 9 | C | B | ❌ |
| 10 | C | D | ❌ |
| 11 | C | C | ✅ |
| 12 | A | A | ✅ |
| 13 | D | D | ✅ |
| 14 | B | B | ✅ |
| 15 | C | C | ✅ |

What I missed:

- **5.** A boundary rule changes on its own so it gets its own review, and nobody can bend it to make new code pass. [15.10](https://agentfactory.panaversity.org/building-ai-workers/code-review/architecture-is-the-control/)
- **7.** The API returns each tool call as a `tool_use` block with its name and input. `stop_reason` only says why the turn ended. [14.9](https://agentfactory.panaversity.org/building-ai-workers/structuring-programs/reading-sdk-code/)
- **9.** A cloud thread's uncommitted work can be lost, so have it pushed to the thread's own branch. [12.6](https://agentfactory.panaversity.org/building-ai-workers/agentic-coding/many-sessions/)
- **10.** The time goes on waiting for a connection, so check how the Worker reaches Neon (Hyperdrive, a sleeping branch). Moving the insert to a queue doesn't fix that. [19.17](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/a-database-behind-a-stateless-server/)

## Reflection

- **What I learned**: I learned about the tracing, observability, evals, testing it with claude api and finding out whether how will agent respond to multiple queuries that can customer or client can ask, with correct outputs known and list it in cases.json and then judge how ai is responding and why. developed architecture.md so agent follows it and run the script on every CI workflow
- What was hard, and how I got past it: The hard part was for me to understand the observability in practical, so whenever I chat with chatgpt, I see the traces, logs, spans, and it works in real time.
- What I will learn next on my own: I will learn how we can train llm as a judge and create human known labelled values and known outputs 
