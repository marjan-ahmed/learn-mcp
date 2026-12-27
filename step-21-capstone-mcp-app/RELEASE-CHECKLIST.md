# Release checklist

Go from top to bottom for every release, staging first, then production.

| Stage | Worker | Sign-in database | Neon branch |
| --- | --- | --- | --- |
| Staging | `slate-staging` | `learn-mcp-step-21-staging-auth` | `staging` |
| Production | `slate` | `learn-mcp-step-21-auth` | `production` |

Below, `$W` is the Worker's name. Claude runs the `cf` commands and I approve them. I type every secret myself.

## 0. Once for each stage

- [ ] D1 sign-in database created, and its migrations applied: `npx cf d1 migrations apply <id> --dir db/d1-auth`
- [ ] Neon branch created, and its owner string saved in the git-ignored `.env.migrations.staging` or `.env.migrations.production`
- [ ] `npm run db:migrate:staging` or `npm run db:migrate:production`
- [ ] Content copied to that branch: subjects, SLOs, passages, packets and approved questions, and no student rows
- [ ] Hyperdrive config created for that branch, logged in as `slate_app`, with query caching **off**
- [ ] Both IDs put in `cloudflare.config.ts` in place of the `TODO` ones. Until then the build stops on purpose
- [ ] Four secrets set, each with `npx cf workers secrets update <NAME> --script-name $W`: `BETTER_AUTH_SECRET`, `CONFIRM_STATE_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. New random values for each stage
- [ ] For payments, four more: `SAFEPAY_API_KEY`, `SAFEPAY_SECRET_KEY`, `SAFEPAY_WEBHOOK_SECRET`, `SAFEPAY_TESTERS`, and in Safepay an endpoint for `https://$W.marjan-ahmed.workers.dev/billing/safepay/webhook` (version 2.0.0 events). Without them Slate works and says paying isn't open
- [ ] In Google Cloud, this redirect address added: `https://$W.marjan-ahmed.workers.dev/api/auth/callback/google`
- [ ] In GitHub: a required reviewer on the `slate-production` environment first, then the variables `SLATE_STAGING_ENABLED` and `SLATE_PRODUCTION_ENABLED`

## 1. Before deploying

- [ ] CI is green, and the citation and marking evals ran (a yellow "skipped" warning means they didn't)
- [ ] `version` in `package.json` raised, with a line in `NOTES.md` on what changed for students
- [ ] New migrations applied to this stage. They only **add**, so the previous version still works after a rollback
- [ ] If what Slate stores has changed, the privacy page says so
- [ ] If the website changed: `npm run build:site`, then the `dist/site` folder uploaded to the Cloudflare Pages project `getslate`
- [ ] The live version's ID written down: `npx cf workers deployments list --script-name $W`

## 2. Staging

- [ ] `npm run deploy:staging`, or push to `main` with CI/CD switched on
- [ ] `npm run smoke -- https://slate-staging.marjan-ahmed.workers.dev`
- [ ] Sign in from Claude with a test account, open one SLO, answer one question
- [ ] With a second test account, "how am I doing?" shows none of the first one's marks

## 3. Production

- [ ] Approve the `slate-production` job in GitHub, or run `npm run deploy:production`
- [ ] The smoke test on the production address
- [ ] One SLO and one practice question from Claude, and the same from ChatGPT

To go slower, upload without releasing (`npx cf workers versions create --mode production`) and send it 10% of the traffic first:
`npx cf workers deployments create --script-name $W --strategy percentage --versions '[{"version_id":"<old>","percentage":90},{"version_id":"<new>","percentage":10}]'`

## 4. Watch for ten minutes

Cloudflare dashboard, the Worker, **Observability** (`NOTES.md`, section 11, explains the fields).

- [ ] No `event = tool_call` line with `outcome = error`
- [ ] No `audit_write_failed`, `pg_client_error` or `rate_limit_error` line
- [ ] No sudden rise in `outcome = refused`
- [ ] Traces: `db.transaction` spans about as fast as before

## 5. Roll back

Do it at once if a student can see someone else's data, if sign-in fails, or if a tool that worked now fails.

- [ ] `npx cf workers deployments create --script-name $W --strategy percentage --versions '[{"version_id":"<old>","percentage":100}]'`
- [ ] The smoke test again, and one tool from Claude
- [ ] If students' data could be seen: take the server offline first (dashboard, the Worker, **Settings**, **Domains & Routes**, turn off the `workers.dev` address), find who was affected in `audit_log`, and tell them
- [ ] Write down what broke, and add a test that would have caught it

A rollback changes the code only. It does **not** undo a migration, a deleted record or a changed secret.

- **A bad migration:** write a new one that fixes it. Don't edit one that has run.
- **Lost or damaged rows:** in Neon, make a branch from a moment before the damage, check it, and copy the rows back. Restoring the whole branch would also undo everything students did since then. The free plan keeps only a short history, so act the same day.
- **A leaked secret:** set a new value. A new `BETTER_AUTH_SECRET` signs everyone out.

Rollback commands are the ones practised on step 18's staging server (2026-12-13). They have not been run on Slate yet.
