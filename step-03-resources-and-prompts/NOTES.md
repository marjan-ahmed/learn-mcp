# Step 03 notes

**Live MCP URL:** https://learn-mcp-step-03.marjanahmed-dev.workers.dev/mcp

The step 02 notes server (`list_notes`, `get_note`, `create_note`, `delete_note`, stored in Workers KV with the binding `NOTES`), copied as a new step. Step 03 adds optional tags on notes, each note as a resource at `note://{id}`, and a `summarize_notes` prompt.

## KV for this step

`npm run dev` and `npm test` use a local KV store, so they need nothing. The deployed Worker uses its own namespace, `learn-mcp-step-03-notes` (id in `wrangler.jsonc`), which Wrangler created on the first deploy. Step 02 keeps its own namespace, so the two steps never share notes.

## Tool, resource or prompt?

The rule I used: **who decides when it happens?** If it's the model, it's a tool. If the app or the user is choosing data to put in front of the model, it's a resource. If a person is choosing a task to start, it's a prompt.

| Feature | Primitive | Why |
| --- | --- | --- |
| `create_note` | Tool | It changes data (it writes to KV), and the model decides to call it when the rep says "log this call". Anything with a side effect has to be a tool, because resources and prompts only read. |
| `delete_note` | Tool | It changes data, and it can't be undone. `destructiveHint: true` lets the host ask the rep before it runs. It could never be a resource. |
| `list_notes` | Tool | It takes arguments the model picks on the spot (`limit`, `cursor`, `tag`), and the model calls it in the middle of a task ("which follow-ups are due?"). A resource list can't take a tag filter or page by cursor here. |
| `get_note` | Tool, and also a resource (`note://{id}`) | The same note is reachable both ways on purpose. The **tool** is for the model: it found an ID in `list_notes` and wants the full text now. The **resource** is for the person or the app: pick a note from the attach menu and pin it to the conversation before asking anything. Same data, different chooser. |
| `note://{id}` | Resource (template) | Read-only data with a stable address, which is exactly what a resource is. The template covers every note without registering each one. ID autocomplete helps a person find one, and `list_changed` tells listening clients when the list moves. |
| `summarize_notes` | Prompt | A task a **person** starts ("summarize my price-list notes"), with one optional argument. It does no work itself: it only writes the opening message, and the model then uses the tools and resources. It isn't a tool because the model would never need to "call" a summary; it can already summarize. |

### What I'd move or change

- **Keep `get_note` as a tool beside the resource.** It's tempting to drop it now that `note://{id}` exists, but in many clients the person or the app attaches resources, and the model can't open one by itself. Removing the tool would leave the model unable to open a note mid-task.
- **Keep `list_notes` as a tool; don't move search into resources.** `resources/list` here shows only the 100 newest notes and can't filter. Filtering and paging belong in a tool.
- **Not a new primitive:** "follow-ups due this week" is a question, not a feature. `list_notes` plus the model answers it, so I wouldn't add a tool or resource for it. If reps ask it all the time, a better fit in step 10 is a skill that explains how to work through follow-ups.
- **`summarize_notes` is a candidate to become a skill later (step 10).** Prompts are user-picked and many clients hide or don't show them yet, while a skill served over MCP is loaded by the model when the task needs it, so the summary steps would work even when the rep never opens a prompt menu.
- **From step 4 on**, each user sees only their own notes, so the resource list and reads must stay `cacheScope: "private"`, as they already are.

## Prompts and skills

MCP prompts are still in the spec and not deprecated, but few servers ship them. A prompt only works if the client shows a menu or slash command for it and a person remembers to pick it, so the procedure it carries is invisible the rest of the time. (Check how ChatGPT shows them when you test, and record it here.)

A **skill served over MCP** (step 10) carries the same kind of procedure but works the other way round:

- **Who picks it:** the model, not the person. It sees the skill's short description and decides the skill is relevant.
- **When it loads:** only when the task needs it. The description is always visible; the full instructions are read (as a `skill://` resource) on demand, so they cost no context until then.
- **Why it travels better:** it doesn't depend on a client having a prompt menu. Any client whose model can read the server's resources can use it, and the procedure kicks in whether or not the person knew it existed.

So prompts stay in this step to learn the third primitive, and reusable procedures move to skills in step 10.

## Practice questions

Practice: (write your answers here before opening the key, for example `1 B, 2 D, ...`)
- 1 C - D
- 2 A
- 3 B
- 4 A - C
- 5 B - D
- 6 B - A
- 7 B
- 8 C
- 9 D
- 10 C - B

## Reflection

- What I learned: I learned about the prompts and resources today and find out that resources are very useful because it contains the data so agent knows it well, so it dont call the tools everytime, so it means low cost and low latency
- What was hard and how I got past it: it was prompts because I was thinking that we have to give server will give prompts to the host like claude or chatgpt, but in reality they are the ready made templates like /summarize so it will summarize without you being explaining 
- What I will learn next on my own: I think we should move towards authentication because mcp topic is done 
