# Step 18: Deploying and Testing

Live server: https://learn-mcp-step-18.marjan-ahmed.workers.dev/mcp (released 2026-12-14 by CI, version 36c7835a-aacc-4a02-8cac-5030b5fbc7e9)

Staging: https://learn-mcp-step-18-staging.marjan-ahmed.workers.dev/mcp (version e13ac783-61ad-4ad3-99f3-44cf87968886)

Project defence video: (add link)

## What was built

1. **Setup.** Step 17 copied here as `learn-mcp-step-18`, with its own D1, KV, queues, Hyperdrive configs and Neon branches.
2. **Environments.** `cloudflare.config.ts` switches on `mode`: development (local), staging and production, each with its own data and secrets.
3. **CI/CD.** `.github/workflows/step-18-ci.yml` runs the tests on every push, deploys main to staging, runs the evals there, and deploys production only after I approve it.
4. **Client test plan.** `CLIENT-TEST-PLAN.md`.
5. **Releases.** `RELEASE-CHECKLIST.md` and `CHANGELOG.md`, with a practice gradual rollout and rollback on staging.

## CI

First run, all four jobs green: https://github.com/marjan-ahmed/learn-mcp/actions/runs/49149788126

- Tests: 507 of 507 passed (55 files), against temporary Postgres containers.
- Evals on staging: tool choice 30 of 30, live read-only calls 11 of 11.
- Production deployed after the approval.

A local run against Neon, started before I added the three release-gate tests (`test/unit/eval-gate.test.ts`), passed 503 of 504. One write-limit test ran past its 2-minute limit; it passed in CI.

## Manual pass in the clients

Screenshots: `claude.png`, `claude-orders.png` and `chatgpt.png`. Both clients were connected to production.

| Check | Claude | ChatGPT |
| --- | --- | --- |
| Last month's orders (table) | pass | pass |
| Sales month by month (chart) | pass | pass |
| Record an order (asks first, then saves) | pass (#406) | pass (#407) |
| 2025 sales report | pass, after naming the tool | started, not published in the screenshot |
| Add a policy document and search it | pass, cited the line | not tested |

Findings:

- "Build me the full sales report for 2025" made Claude draw three charts instead of using `generate_sales_report`. Naming the tool worked.
- ChatGPT's summary said 294 units for November and Claude said 284. I have not checked which is right.
- ChatGPT was first connected to my step 17 server by mistake. I added step 18 as its own connector.

The other rows of `CLIENT-TEST-PLAN.md` are not tested.

## Limits of this setup

- No custom domain: my account has none, so both servers are on workers.dev.
- Staging has no dedicated enterprise database: the free plan allows 10 Hyperdrive configs.
- To free configs, I removed the enterprise ones of steps 14, 15 and 16. Their shared companies still work.
- The cross-tenant tests run in CI against Postgres containers, not against the staging server.
- The eval token lasts an hour, so it has to be renewed before a release.

## Tenant isolation

Production, staging and development each have their own sign-in database, KV, queues and Neon database, and their own secrets. Inside each, the company comes only from the verified token and row-level security is forced on every business table.

## Practice questions: 

- 1 C
- 2 A
- 3 B
- 4 C
- 5 B
- 6 C, A
- 7 B, D
- 8 B, C
- 9 C, D
- 10 A
- 11 B, A
- 12 B
- 13 B
- 14 A, D

## Reflection

- **What I learned**: I learn how to make a production ready mcp server, why to use staging and production env, how to release it without any errors for customers, how we can add gradual rollback and rollout to ensure client's smooth experience
- **What was hard, and how I got past it**: my claude API tokens are ended, so staging environment will be saying its failed, but when you see it in the server, it was passed on the previous commits, but now it will fail because CI runs it, and i dont have credits.
- **What I will learn next on my own**: I will try to use openrouter free model for it if it works, I will learn how and from which platform to buy and host custom domain for the connector
