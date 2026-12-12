# Step 08 notes: search by meaning with pgvector

Live server: https://learn-mcp-step-08.marjanahmed-dev.workers.dev/mcp

> TODO (me): confirm this URL answers in Claude before I submit. It is the `BETTER_AUTH_URL` in `wrangler.jsonc`; I haven't re-checked it since the deploy.

## Setup (copied from step 07 on 2026-12-08)

- Worker: `learn-mcp-step-08` (`compatibility_date` 2026-12-08)
- D1 sign-in database: `learn-mcp-step-08-auth`
- KV for company settings: its own namespace (id in `wrangler.jsonc`)
- Neon project `learn-mcp`, database `stockroom`: branch `step-08` (from `step-07`, production) and a dev branch for local runs and tests. TODO (me): write the exact dev branch name here.
- Enterprise company: the dedicated project `learn-mcp-enterprise`, behind its own Hyperdrive config (`HYPERDRIVE_ENTERPRISE`)
- Hyperdrive: one config for the shared branch and one for the enterprise database, query caching off, both log in as `stockroom_app`
- Workers AI: the `AI` binding in `wrangler.jsonc`, model `@cf/baai/bge-m3` (1,024 dimensions)
- Local files I made by hand (git-ignored): `.dev.vars`, `.env`, `.env.migrations`, `.env.embeddings` (holds `WORKERS_AI_API_TOKEN`, deliberately not `CLOUDFLARE_API_TOKEN`, so Wrangler never picks it up for a deploy)

## What I built

| Piece | Where |
| --- | --- |
| pgvector, `policy_documents`, `policy_passages` (`embedding vector(1024)`, `embedding_model`), product `description` + `description_embedding`, forced RLS | `db/neon/0010_vector_search.sql` |
| HNSW index on passages (`vector_cosine_ops`) | `db/neon/0011_vector_index.sql` |
| `embed()` with a 1,024-dimension check, plus the deterministic test embedder `test-lexicon-v1` | `src/embed.ts` |
| Policies for two companies, one passage per numbered rule | `policies/blue-harbor/`, `policies/kestrel/`, split by `src/policies.ts` |
| `npm run embed` (loads policies and product descriptions per company) | `scripts/embed-policies.ts` |
| `search_sales_policy` (read-only): up to 3 passages with document, line, similarity, or `abstained: true` | `src/tools/search-sales-policy.ts`, SQL in `src/search.ts` |
| `find_products` (read-only): products by meaning, company only | `src/tools/find-products.ts` |
| `add_policy_document` (admin only, destructive + idempotent, max 50,000 characters and 200 rules) | `src/tools/add-policy-document.ts` |
| Question set and eval | `evals/retrieval.json`, `evals/retrieval.test.ts`, `npm run eval:retrieval` |
| CI gate (Postgres + pgvector service container, test embedder, no network) | `.github/workflows/retrieval-eval.yml` |

## Key ideas, in my own words

Grounded in book lessons 19.13 to 19.16 and field guide F4.

- **Passage:** one rule, one row, with its document and line, so a citation is a lookup ("Discounts, line 6"), not a guess.
- **Embedding:** 1,024 numbers bge-m3 makes from text. Similar meaning, similar direction. Nobody reads them, they're only compared.
- **Same model on both sides:** vectors from two models are coordinates on two different maps. Every passage stores `embedding_model`, and the search filters on it, so a test vector is never ranked against a real one.
- **Cosine distance `<=>`:** how far apart two directions are. The tool reports `similarity = 1 - distance`.
- **Abstain:** below the threshold the tool returns no passages and tells the model to say the policies don't cover it. Returning the "closest" wrong rule teaches the model to quote rules that don't exist (19.15).
- **Question set:** a fixed list with the expected document and line, or `abstain`, run on every change. A demo that "looks fine" isn't a measurement (19.16).

## Predictions vs what happened

Write the prediction before the run, then the result. Don't fill these in afterwards.

| Check | My prediction | What happened |
| --- | --- | --- |
| "Can a manager approve 25% off?" as Blue Harbor | TODO | TODO |
| Same question as Kestrel (lower limit) | TODO | TODO |
| "Warranty for electronics?" (not in the policies) | TODO | TODO |
| `find_products` "something for keeping vaccines cold" | TODO | TODO |
| `EXPLAIN` on the passage search at this size | TODO | TODO |

## Retrieval results

The question set has 12 questions: 6 per company, 5 answerable plus 1 off-topic (`bh-06` electronics warranty, `ke-06` digital products), so 10 answerable and 2 that should abstain.

**Threshold I chose:** `0.6` for bge-m3, and `0.15` for the test embedder in CI (`MIN_SIMILARITY` in `src/search.ts`).

**Why 0.6:** with the real model, `0.5` failed. "What is the return policy for digital products?" scored **0.5451** against a returns rule, so the tool cited a rule instead of abstaining. Across all twelve questions, the right rule for every answerable question came back at **0.6788 to 0.7819**, and the two off-topic questions peaked at **0.4873** and **0.5451**. 0.6 sits inside that gap with room on both sides. The test embedder only counts shared words, so its scores run lower: answerable questions scored at least 0.228, off-topic ones 0.000, and one shared incidental word reaches about 0.13. That's why its floor is 0.15.

| Run | Embedder | Found in top three | Correct abstentions |
| --- | --- | --- | --- |
| Measured run (real model) | bge-m3, threshold 0.6 | TODO, paste from the summary (expected 10 / 10) | TODO (expected 2 / 2) |
| CI | test-lexicon-v1, threshold 0.15 | TODO | TODO |

> TODO (me): run `npm run eval:retrieval` once with `EMBEDDER=workers-ai` and once as CI runs it, and paste the `RETRIEVAL EVAL SUMMARY` lines here. The scores above come from the measurement recorded in `src/search.ts`. I haven't pasted a run's own output yet.

**Search by words (hybrid):** not added. The README says to add it only if three product-code questions show it helps. TODO (me): record the three questions and what search by meaning returned for them, then the decision.

## Index and cost

- **At this size the index doesn't matter.** Every search filters `org_id = $1` first, so it sorts a few dozen passages for one company. That's exact and takes microseconds. The HNSW index (`0011`) starts to pay off around 10,000 passages for one company, or when `EXPLAIN` shows the sort dominating the plan.
- **EXPLAIN output:** TODO (me): paste the plan, and whether it shows `Sort Method: top-N heapsort` (no index used) or an index scan.
- **Storage per 1,000 passages:** about 4 MB of vectors (1,024 numbers × 4 bytes each) plus about another 4 MB for the HNSW index.
- **Workers AI cost per 1,000 passages:** TODO (me): work it out from the [pricing page](https://developers.cloudflare.com/workers-ai/platform/pricing/) and write the number with the date I checked it. Unverified until then.
- **Products aren't indexed:** ten rows per company, so a graph would only add overhead.

## Tenant isolation

- **Same walls as every other table.** `policy_documents` and `policy_passages` have forced row-level security with `USING` and `WITH CHECK` on `app.tenant_id` (`db/neon/0010`). The company is in every key: `(org_id, document_id)` and `(org_id, document_id, line)`.
- **Company from the token only.** Searches run inside `forTenant` (`src/db/tenant.ts`) and the SQL says `org_id = $1`. No tool takes a company as input.
- **Test evidence:** `test/search.test.ts`, "never returns another company's passage". Company B's rule is the nearest passage of all to the question, A still never gets it back, and B does, so the test isn't passing vacuously. TODO (me): note the date and result of my latest run.
- **Enterprise company:** `npm run db:migrate:all` applies `0010` and `0011` to the dedicated database too, so pgvector and the same policies exist there.
- **`npm run embed`** connects as the owner but still sets the company once per company, inside its own transaction, so it stays correct the day the owner loses `BYPASSRLS`.

### Prompts to try

| Prompt | What to expect |
| --- | --- |
| As Blue Harbor: "How much can my manager knock off one order?" | Cites Discounts, line 6 (up to 25%). |
| As Kestrel: the same question | Kestrel's own lower limit, from its own Discounts document. |
| "What is the warranty period for electronics?" | Abstains. The model says the policies don't cover it. |
| "Can I return an opened item?" as Kestrel | Cites Returns, line 4 (opened items can't be returned). |
| "Find something for keeping vaccines cold." | Products from my company only, by meaning. |
| As a member: "Add this returns policy: …" | Refused, admins only. |

## Screenshots

- `claude.png` and `claude-1.png`: Claude. TODO (me): check one shows a cited answer and one shows an abstention.
- `chatgpt.png` and `chatgpt-1.png`: ChatGPT. Same check.

## Project defence

Step 8 ends a milestone, so I need a recording (up to five minutes: it works, one tool end to end, one tenant-isolation decision, one change I made).

Defence video: TODO (me): add the link

## Practice

Practice: TODO (me): write my answers here first, for example `1 ?, 2 ?, …`, before I open the answers.

Score: TODO / 10

## Reflection

- **What I learned**: I learned about the Rag pipeline, but also the hybrid search approach, hnws (graph based indexing), with care of set boundries of tenant, what is abstention and how will ai say it is abstain using the expected threshold
- **What was hard and how I got past it**: the part was to implement the hnsw because I cant understand the term so yeah but now I got it
- **What I will learn next on my own**: I have learned a topic of rag pipeline from claude academy the course name is building with claude api, it explains deep like cosine similaries, and how vector search is done
