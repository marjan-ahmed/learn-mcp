# Step 02 notes

**Live MCP URL:** https://learn-mcp-step-02.marjanahmed-dev.workers.dev/mcp

Account notes for Stockroom's sales reps: `list_notes`, `get_note`, `create_note` and `delete_note`, stored in Workers KV (binding `NOTES`).

## Set up KV before deploying

`npm run dev` and `npm test` use a local KV store, so they need nothing. Before the first deploy, create the namespace:

```
npx wrangler kv namespace create learn-mcp-step-02-notes
```

Then paste the `id` it prints into `wrangler.jsonc`, next to `"binding": "NOTES"`.

## Practice questions

Practice: (write your answers here before opening the key, for example `1 B, 2 D, ...`)
- 1 B
- 2 D
- 3 B
- 4 D
- 5 A
- 6 B
- 7 D
- 8 A
- 9 D
- 10 D

## Reflection

(Three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own.)
I learnt a lot of things, like basically, the better you describe about the tool like how it should be working, what inputs it expects, what should be the output format, what to not do, it will be best for ai to choose the tools effectively, understanding workers KV is used for dynamic web apps, apis but I read the official documentation and understand it with some real life examples, will be learning about the mcp parts ahead 
