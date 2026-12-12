# Step 03 — Resources and Prompts (notes)

Live server: **https://learn-mcp-step-03.stockroom-nimra.workers.dev/mcp**

Deployed `learn-mcp-step-03`, version id `f7e489e7-61b0-4b5d-90ae-082d8700c8cb`,
startup 66 ms, upload 1251.06 KiB (gzip 217.71 KiB). Steps 01 and 02 are untouched
and still live at `…-step-01…` and `…-step-02…`.

## What this step adds

The same notes data, now reachable through all three MCP primitives:

| Primitive | Who chooses it | What it is here |
| --- | --- | --- |
| Tool | the **model** | `list_notes`, `get_note`, `create_note`, `delete_note` (unchanged from step 02) |
| Resource | the **app or user** | every note at `note://{id}`, listed by `resources/list`, read as markdown by `resources/read` |
| Prompt | the **user** | `summarize_notes`, with one optional `customer` argument |

Step 03 uses its own KV namespace (`4ef81bf13385417f8394fc5e3c7b6690`), so notes
saved while testing step 02 do not appear in step 03, and the two Workers can be
graded side by side.

## Files

| File | Purpose |
| --- | --- |
| `src/index.ts` | The four tools, plus `registerNoteResources` / `registerNotePrompts` and the list-changed notification |
| `src/resources.ts` | The `note://{id}` resource template, its `list` callback and its markdown rendering |
| `src/prompts.ts` | `summarize_notes`: argument schema and the message the model receives |
| `src/notes-store.ts` | KV reads and writes (unchanged apart from a `noteUri` helper) |
| `test/notes.spec.ts` | Step 02's tool tests (still valid) |
| `test/resources.spec.ts` | New: resources list/read, a deleted note, a crafted URI, and the prompt |

## Design decisions

- **Notes are a resource, not another tool.** "Attach this account's notes to the
  chat" is a choice the person makes in the client, so the data belongs at a URI.
  A `get_note` tool already exists for when the *model* needs one note, and that
  is the point: the same data, chosen by different parties.
- **A template, not one resource per note.** `note://{id}` covers notes that do
  not exist yet. `resources/list` returns the notes that exist right now, and its
  entries carry metadata only, so a picker with many notes stays small. The note
  body arrives on `resources/read`.
- **The URI is validated like tool input.** Resource reads take a URI from the
  client, so the read callback re-checks the id against the same
  `/^[A-Za-z0-9-]{1,64}$/` pattern the tools use. A crafted `note://../secret`
  never reaches KV (the SDK rejects it as no match for the template, and the
  pattern would reject it as well).
- **A missing note is an error, not an empty resource.** `resources/read` has no
  `isError` flag, so the read throws a clear message ("It may have been deleted;
  list the notes again") that the host shows as a failed read.
- **The prompt's argument is the customer, not a tag.** The step's brief says
  "an optional tag", but these notes have no tags: they have a customer and a
  date. The filter people actually have is the customer. An argument nobody can
  fill would teach the wrong lesson.
- **List-changed notification on create and delete.** `handler.notify.
  resourcesChanged()` publishes `notifications/resources/list_changed`. Only
  clients holding an open `subscriptions/listen` stream on the *same* Worker
  receive it, because the default event bus lives in that Worker's memory. That
  is fine for this step: a client that opens the resource picker asks
  `resources/list` and sees current notes either way. Fanning notifications out
  across many Workers needs a shared bus, which is a later, optional concern.

## Why prompts are kept small, and what replaced them

MCP prompts are still in the 2026-07-28 spec and are not deprecated, but few
clients surface them, so a prompt is often unreachable in practice even when it
works. Its job — "do this recurring procedure properly" — is now usually done by
a **skill served over MCP** (step 10): the skill is a `skill://` resource the
*model* loads when it needs it, so it works in any client that can read
resources, without a slash menu. A prompt is picked by the person and pinned to
one message; a skill is discovered by the model and reused across the whole
conversation. That is why this step ships one small prompt to learn the
primitive, and step 10 ships skills for real procedures.

## Commands

```bash
cd step-03-resources-and-prompts
npm install
npm run typecheck     # wrangler types && tsc
npm test              # vitest, in the Workers runtime
npm run dev           # local Worker on http://localhost:8787/mcp
npm run deploy
```

KV namespace (once per step, then paste the id into `wrangler.jsonc`):

```bash
npx wrangler kv namespace create NOTES_STEP3
```

## Verification

### Typecheck

```bash
npx tsc          # clean, 0 errors
```

As in steps 01 and 02, the full `wrangler types` crashes on this Windows machine
(workerd `0xc0000005`), so `tsc` was run on its own against the hand-maintained
`worker-configuration.d.ts`. `npm test` cannot run here either: workerd crashes at
startup (`thread 'main' has overflowed its stack`). Verification below is against
the deployed Worker with Node `fetch`, and the tests are ready for a machine or CI
where workerd runs.

### Deploy

`wrangler deploy --dry-run` reported the `env.NOTES` binding and a 1251.06 KiB
bundle; the real deploy succeeded as version `f7e489e7-61b0-4b5d-90ae-082d8700c8cb`.

### Live tests against the deployed `/mcp`

| Call | Result |
| --- | --- |
| `tools/call` `create_note` (Step Three Traders) | `Saved note cf33be34… for Step Three Traders.` |
| `resources/list` | 1 resource, `note://cf33be34…`, `mimeType: text/markdown`, metadata only (no body) |
| `resources/read` on that URI | Markdown: `# Step Three Traders`, the note text, save time and id |
| `prompts/list` | One prompt, `summarize_notes`, one argument `customer`, `required: false` |
| `prompts/get` with `customer: "Step Three Traders"` | First line: `Summarize the saved account notes for the customer "Step Three Traders" (match the name case-insensitively).` |
| `resources/read` on `note://../secret` | Rejected: `Resource not found: note://../secret` — never reached KV |
| `tools/call` `delete_note` | `Deleted note cf33be34… (Step Three Traders).` |
| `resources/read` after the delete | Error: `No note has the id "cf33be34…". It may have been deleted; list the notes again.` |
| `resources/list` after the delete | Resource gone |

## Testing in the clients

Connect the URL as a custom connector (`claude.ai`: **Settings → Connectors → Add
custom connector**; ChatGPT: **Settings → Apps & Connectors → Advanced → Developer
mode → Add custom connector**).

1. "Save a note: Karachi Foods wants the new price list by Friday." → `create_note`
2. "What notes do we have about Karachi Foods?" → `list_notes`
3. Look for a resource picker or an attachment control: if the client shows one,
   attach `note://…` and ask "summarize the note I attached".
4. Look for `summarize_notes` in the client's prompt or slash menu and run it.

**What to expect:** custom-connector UIs differ in what they show. Some expose
**tools only**, with no resource picker and no prompt menu, so the new primitives
stay invisible there even though the server serves them.

### What each client actually showed

Tested on free plans, with the connector added as `stockroom-step03`:

- **claude.ai** (`claude.png`): the connector was used (`Used stockroom-step03`
  shown above the answer). I asked "Summarize the saved account notes for Karachi
  Foods". It called the notes tools, found exactly one note in total — for a
  *different* customer, **Step Three Traders** (29 Nov 2026, price list on Friday)
  — and said there were no notes for Karachi Foods. That is the behaviour we want:
  it listed what exists and did not invent a Karachi Foods note. No resource
  picker and no prompt/slash menu appeared on the free plan.
- **ChatGPT** (`chatgpt.png`): the same question, and the same honest answer —
  "I checked the saved account notes for Karachi Foods, but there are currently no
  notes saved for this customer." No resource picker and no prompt menu either; the
  app ran the tools only.
- **Protocol proof** (the table above): `resources/list`, `resources/read`,
  `prompts/list` and `prompts/get` were all exercised directly against the live
  `/mcp` URL, including a rejected crafted URI and a read after delete. So the
  resources and the prompt work; these hosts simply do not render them yet.

Honest limitation: neither screenshot shows a note *attached as a resource* or
`summarize_notes` picked from a menu, because neither free-plan client surfaces
those controls. The steps that follow do not depend on it — step 09 draws widgets
inside the chat, and step 10 serves procedures the model loads itself.

Client support for resources and prompts varies by host and plan, so a missing
picker is a client limitation, not a broken server. Steps 09 (widgets) and 10
(skills) reuse resources in hosts that do support them.

## Commit, tag and push (terminal, no GitHub Desktop)

```bash
cd ..
git status
git add step-03-resources-and-prompts
git commit -m "step-03: notes as resources, summarize_notes prompt and list-changed notifications"
git tag step-03-done
git push origin main --tags
```

If the push is rejected because the bootcamp repo added commits, merge first
(never rebase, the earlier tags are already published):

```bash
git fetch origin
git merge origin/main --no-edit
git push origin main --tags
```

## Reflection

- **What I learned:** I learned that the model chooses tools, the app or user chooses resources, and the user chooses prompts. The same notes data can be offered through all three.
- **What was hard, and how I got past it:** Claude and ChatGPT on the free plan showed no resource picker or prompt menu. I tested `resources/list`, `resources/read`, `prompts/list` and `prompts/get` directly against the live server, which confirmed they work.
- **What I will learn next on my own:** I will try MCP Inspector to see and test resources and prompts visually.
