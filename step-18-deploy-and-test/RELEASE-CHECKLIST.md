# Step 18: release checklist

Run it top to bottom for every release. `$W` is the Worker: `learn-mcp-step-18-staging` first, then `learn-mcp-step-18`.
Set `CLOUDFLARE_ACCOUNT_ID` before any `cf` command.

## 1. Versioning and changelog

- [ ] Choose the number: patch (fix), minor (new tool or field), major (a tool removed or renamed, or an input changed so old calls fail)
- [ ] Set `version` in `package.json`
- [ ] Add the entry to `CHANGELOG.md`: date, what changed for users, any migration
- [ ] After merging, note the Cloudflare version ID next to the entry

## 2. Before deploying

- [ ] Tests, typecheck and `npm run check:architecture` pass in CI
- [ ] New migrations applied, staging first: `npm run db:migrate:staging` (Neon) and `cf d1 migrations apply <staging D1 id> --dir db/d1-auth`
- [ ] Migrations only add (new column or table), so the previous version still works if you roll back
- [ ] New secrets set on the Worker (`cf workers secrets update <NAME>`, typed by you)
- [ ] Note the version that is live now: `cf workers deployments list --script-name $W`

## 3. Staging

- [ ] `npm run deploy:staging`
- [ ] `/mcp` answers 401 without a token
- [ ] `npm run eval:token`, then `npm run evals:gate` passes
- [ ] The cross-tenant tests pass

## 4. Gradual rollout to production

- [ ] Upload without releasing: `cf workers versions create --mode production --message "v<number>"`
- [ ] 10% of traffic: `cf workers deployments create --script-name $W --strategy percentage --versions '[{"version_id":"<old>","percentage":90},{"version_id":"<new>","percentage":10}]'`
- [ ] Watch for 10 minutes (section 6)
- [ ] 100%: the same command with only `<new>` at 100
- [ ] If cron schedules changed: `cf workers triggers deploy --mode production`

A change to Durable Object classes can't be split like this: deploy it in one go with `npm run deploy:production`, after testing it on staging.

## 5. Rollback

- [ ] `cf workers deployments create --script-name $W --strategy percentage --versions '[{"version_id":"<old>","percentage":100}]'`
- [ ] `/mcp` answers, and one read tool works from Claude
- [ ] Write down what broke

A rollback changes the code only. It does **not** undo Neon or D1 migrations, KV values, Durable Object storage, messages already on a queue, or Workflow runs already started.

## 6. What to watch after each release

In the dashboard, **Workers & Pages** → `$W` → **Observability** (details in `OBSERVABILITY.md`).

- [ ] **Events:** `event = tool_call` with `outcome = error` should be none. Note any `error_type` and `request_id`
- [ ] A rise in `outcome = refused`, by `code` (`forbidden`, `rate_limited`, `unavailable`)
- [ ] `event = audit_write_failed` and `sales_db_error` lines
- [ ] **Traces:** slow `tool <name>` spans, and failed `db.transaction`, `queue.consume` or `workflow.*` spans
- [ ] **Queues:** both dead-letter queues stay empty
- [ ] **Metrics:** error rate and CPU time, compared with before the release

Roll back if any tool errors that worked before, if a cross-tenant check fails, or if sign-in breaks.

## Practice rollback, 2026-12-13 (staging)

| Step | Versions | `/mcp` without a token |
| --- | --- | --- |
| Before | `b6809734` 100% | 401 |
| Uploaded a new version | `7d99f5a1` | not released |
| Gradual rollout | `b6809734` 90%, `7d99f5a1` 10% | 401, 4 of 4 |
| Rollback | `b6809734` 100% | 401, 4 of 4 |

This checked that the traffic split and the rollback work and the server stays up. Both versions had the same code, and no signed-in tool call was made. Production was not touched.
