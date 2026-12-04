# Step 01 notes

**Live MCP URL:** https://learn-mcp-step-01.marjanahmed-dev.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers with two tools: `greet` (required `name`) and `get_time` (optional IANA `timezone`, UTC by default). No sign-in yet.

## Run it locally

From this folder:

```
npm install
npm run dev
```

The server listens on http://localhost:8787/mcp. Open the MCP Inspector with `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, enter that URL and connect.

## Test it

```
npm run typecheck
npm test
```

`typecheck` runs `wrangler types` then `tsc` (type-check only). `test` runs Vitest inside the Workers runtime and sends 20 concurrent `greet` calls, as a 2026-07-28 request and as a 2025-era request, checking that every reply has its own name.

## Deploy it

```
npx wrangler login
npm run deploy
```

The Worker is `learn-mcp-step-01`. The MCP URL is the Worker's workers.dev address plus `/mcp`.

## How it is built

- `src/index.ts` builds the handler once with `createMcpHandler(createServer, { route: "/mcp" })`.
- `src/server.ts` is the factory: a new `McpServer` per request, so nothing from one request can reach another.
- `src/tools/greet.ts` and `src/tools/get-time.ts` define the tools with Zod input and output schemas and read-only annotations.

## Things worth knowing

- On Windows, `wrangler dev` and `npm test` need the Microsoft Visual C++ Redistributable (x64). Without it workerd.exe cannot start and Wrangler shows `write EOF`.
- `@modelcontextprotocol/client` is pinned only because `agents` lists it as a required peer dependency. `vite` is pinned because this machine's npm has `legacy-peer-deps` on, which skipped Vitest's peer dependency on it.
- A shared module-level `McpServer` failed the 2025-era concurrency test but passed the 2026-07-28 one, so both are kept.

## Practice questions

Practice: (write your answers here before opening the key, for example `1 B, 2 D, ...`)
- 1 B
- 2 D
- 3 A
- 4 C
- 5 A
- 6 C
- 7 D
- 8 D
- 9 B
- 10 C

## Reflection

(Three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own.)

I learned about the difference between 2025 and 2026 mcp sdk specification. the previous version was simply one person serving every concurrent users, while new changes servers fresh response to every upcoming users, so there is no state and memory between them. the hard was the EOF crash workerd couldn't start without the Visual C++ runtime. So I download it first, I will be learning cloudflare workers and its own tools in deep Insha Allah
