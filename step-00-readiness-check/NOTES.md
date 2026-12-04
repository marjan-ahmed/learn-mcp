# Step 00: Readiness check notes

## Tool versions

Checked on 2026-12-04.

| Tool | Version | OK? |
| --- | --- | --- |
| Node.js | v24.22.3 | Yes (updated from v24.19.0, which was below the 24.22.1 minimum) |
| npm | 11.6.2 | Yes |
| Git | 2.49.0 | Yes |
| Wrangler (`npx wrangler`) | 4.171.0 | Yes |

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes | I pushed the commit and created the `step-00-done` tag. |
| 2. The terminal | Yes | The versions all print. Node is now v24.22.3. An environment variable set in one terminal session is temporary and exists only in that shell process's memory, so a new window doesn't have it. |
| 3. Reading TypeScript | Yes | 1. Returns `{ ok: false, message: "sku and a positive whole quantity are required" }`, because `int()` rejects 2.5 (a whole number is required). 2. The `await` waits for the response from the server before the next line uses it. 3. Returns `{ ok: false, message: "Stock service answered 404" }`, because `res.ok` is false for any status outside 200 to 299. |
| 4. HTTP, JSON and APIs | Yes | The status line is `HTTP/1.1 200 OK`, and `Content-Type` is `application/json`. `"default_branch"` is `"main"` in the JSON body. For a repo that doesn't exist, I expect `404`. |
| 5. SQL basics | Yes | One row: `Karachi Foods \| 500`. `WHERE` removes order 12 (total 50) before grouping, so Lahore Traders drops out. Karachi Foods' orders (300 and 200) sum to 500. `orders.customer_id` is a foreign key to `customers.id`. |
| 6. Keeping secrets safe | Yes | Locally, `NEON_URL` is read from `.dev.vars`. In production, it is set with `wrangler secret put NEON_URL`. The `.gitignore` lines are `.dev.vars` and `.dev.vars.*`, with `!.dev.vars.example` kept as an exception. After a real key is pushed, I rotate it first, because deleting the commit isn't enough. |
| 7. Working with Claude in a Claude project | Yes | I set up the project. In this thread, Claude planned before changing anything and waited for my approval. For the deployment question, Claude answered that a remote server over streamable HTTP fits, without editing files. For what Claude can reach, Claude named the folder `learn-mcp`, its run-command and edit permissions, and the accounts it has no access to yet (GitHub, Cloudflare and Neon). Note: these checks ran in the project thread that set up this step, not in a separate new thread. |

## Reflection

- What I learned:
I have known most of the things, but as technology and tools are evolving, so I have also read the summaries of refernce that are mentioned in the bootcamp's steps readme file. I have learned about cloudfare and its tools like worker, d1, kv and many other supporting tools to deploy in it

- What was hard and how I got past it:
everything was easy, but the typescript got me, I read some of the agent factory pages to revise my concepts of typescript like schema, zod and aliases but thank god, it takes time but several reading make it easier

- What I will learn next on my own:
I will be doing master in serverless platforms sir has introduced in our tech stack like neon, cloudflare, better auth and more from yt toturials, official docs and agent factory book