# Bad tool vs good tool: `save` vs `create_note`

Both tools store a note in Workers KV. Only [`create_note`](src/tools/create-note.ts) is registered. The bad one, [`save`](src/tools/bad/save.ts), exists only for this comparison.

This is what the model sees for each one in `tools/list`, which is all it ever sees:

| | `save` (bad) | `create_note` (good) |
| --- | --- | --- |
| Name | `save` | `create_note` |
| Title | none | "Save an account note" |
| Description | none | What it saves, when to use it ("record, log, jot down or remember something about a customer"), that it never changes an existing note, and that it returns the note's ID |
| Input | `data`: anything | `account` (1 to 100 characters), `kind` (one of `call`, `meeting`, `email`, `visit`, `other`), `text` (1 to 2,000 characters), optional `followUpOn` (`YYYY-MM-DD`), each with a description and an example |
| Output | the text "ok" | the saved note with its ID, as `structuredContent` matching an output schema, plus a one-line summary |
| Annotations | none, so ChatGPT treats it as a write and a host can't tell if it's destructive | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false` |
| Errors | KV failures throw, bad input is stored anyway | a readable `isError` result with a next step |

## Why the good one gets called correctly more often

**It gets picked at all.** Some clients, claude.ai among them, search tool names and descriptions for the user's words and show the model only the matches. "Note down that I called Ali at Karachi Foods" matches "note", "account" and "customer" in `create_note`. `save` has no description, and its one-word name could mean a file, a setting or a draft, so it may never be shown. If it is shown, it's a guess.

**It gets called with the right arguments.** With `data: any`, the model invents a shape. It might send a string one time and `{ "customer": "...", "note": "..." }` the next, and the server stores both. Nothing downstream can rely on either. The good schema tells the model which fields exist, which are required, which kinds are allowed and how to write a date. A wrong call fails at once with a message saying how to fix it.

**The next call works too.** `save` answers "ok", so the model has no ID to pass to `get_note` or `delete_note`, and the user can't fix a mistake. `create_note` returns the ID and the saved fields, so the model can confirm what it saved and use it straight away.

**The host can protect the user.** Without annotations, the host has to assume the worst about every call. The good tool tells the host it writes but never destroys anything, so confirmations show up where they matter, on `delete_note`, and not on every call.

The model never reads the handler code, only the name, description and schemas. So those are the real interface, and good design there is what makes a server usable.
