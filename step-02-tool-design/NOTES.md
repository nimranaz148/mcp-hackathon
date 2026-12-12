# Step 02 — Designing Good Tools (notes)

Live server: **https://learn-mcp-step-02.stockroom-nimra.workers.dev/mcp**

Deployed `learn-mcp-step-02`, version id `ac370386-32a3-4eca-aea5-7148fbf0826c`,
startup 57 ms, upload 1239.69 KiB (gzip 214.77 KiB). Step 01's Worker is untouched
and still live at `https://learn-mcp-step-01.stockroom-nimra.workers.dev/mcp`.

## What this step adds

Step 01's `greet` and `get_time` demo tools are replaced by the four notes tools
Stockroom asked for. Notes are stored in **Workers KV** (binding `NOTES`), not in
the Worker's memory, because Cloudflare may answer the next call from a different
copy of the Worker in a different region.

| Tool | Kind | What it does |
| --- | --- | --- |
| `list_notes` | read-only | Newest notes first, optional `customer` filter and `limit` |
| `get_note` | read-only | One note in full by id |
| `create_note` | write | Saves a new note (`customer` + `text`) and returns its id |
| `delete_note` | destructive | Permanently removes one note by id |

## Files

| File | Purpose |
| --- | --- |
| `src/index.ts` | The four tools: names, descriptions, input/output schemas, annotations, error replies |
| `src/notes-store.ts` | KV reads and writes (`note:<id>` keys, `createdAt` in KV metadata so listing can sort without fetching every value) |
| `src/bad-example.ts` | A deliberately bad tool (`data`, no description, loose schema). **Not registered**; used only for the comparison |
| `BAD-VS-GOOD.md` | Short comparison of the bad tool with `create_note` |
| `test/notes.spec.ts` | Tests for create → get → list, ordering, unknown id, delete, and a bad id |

## Design decisions

- **Names say action + object.** `create_note`, not `data` or `note`. The model
  chooses from the name and description, not from the code.
- **Descriptions say when to use and when not to.** `delete_note` tells the model
  to look the note up first when the request is ambiguous.
- **Tight schemas.** `customer` 1–80 chars, `text` 1–500, `limit` an integer 1–50,
  ids must match `/^[A-Za-z0-9-]{1,64}$/`, which also stops `note:../` style keys
  from leaving the notes prefix.
- **Structured output.** Every tool declares an `outputSchema` and returns
  `structuredContent` beside a one-line text summary, so a host or a widget
  (step 9) can read the data without parsing prose.
- **Annotations.** Reads are `readOnlyHint: true`; `create_note` is a write but
  not destructive; `delete_note` is `destructiveHint: true` and
  `idempotentHint: true`, so hosts can warn or confirm before it runs.
- **Errors the model can recover from.** A missing id returns `isError: true`
  with "No note has the id … Call list_notes to see the ids that exist." instead
  of throwing.
- **No state in memory.** The tools read bindings through
  `import { env } from "cloudflare:workers"`, which is request-scoped; nothing
  about a caller lives in module scope.

## Commands

```bash
cd step-02-tool-design
npm install
npm run typecheck     # wrangler types && tsc
npm test              # vitest, in the Workers runtime
npm run dev           # local Worker on http://localhost:8787/mcp
npm run deploy
```

KV namespace (once per step, then paste the id into `wrangler.jsonc`):

```bash
npx wrangler kv namespace create NOTES
```

## Verification

### Typecheck

```bash
npx tsc          # clean, 0 errors
```

`npm run typecheck` runs `wrangler types && tsc`; the full `wrangler types` still
crashes on this Windows machine (workerd `0xc0000005`, the same upstream bug as
step 01), so `tsc` was run on its own. `worker-configuration.d.ts` was updated by
hand to add the `NOTES: KVNamespace` binding.

### Deploy dry-run

`wrangler deploy --dry-run` reported the `env.NOTES` KV binding and a
1239.69 KiB bundle.

### Live tests against the deployed `/mcp` (Node `fetch`)

| Call | Result |
| --- | --- |
| `tools/list` | `list_notes`, `get_note`, `create_note`, `delete_note`; annotations `readOnlyHint: true` on the two reads, `destructiveHint: true` on `delete_note` |
| `create_note` (Karachi Foods) | `Saved note 958d30a8… for Karachi Foods.` + `structuredContent.note` with id, customer, text, createdAt |
| `get_note` on that id | Full note text, 200 |
| `list_notes` with `customer: "karachi foods"` | 1 note, matched case-insensitively, newest first |
| `get_note` with a random uuid | `isError: true` — "No note has the id … Nothing was changed. Call list_notes to see the ids that exist." |
| `get_note` with `id: "note:../secret"` | Rejected by the schema before the body ran (`isError: true`) |
| `delete_note` | `Deleted note … (Lahore Traders).` |
| `delete_note` again | `isError: true` — "… so nothing was deleted." |
| `list_notes` with `limit: 5` | Only the remaining note, so the delete really removed the row from KV |

`npm test` could not run on this machine: workerd crashes at startup
(`thread 'main' has overflowed its stack`, `0xc0000005`), the same Cloudflare
Windows bug noted in step 01. The tests in `test/notes.spec.ts` are ready for a
machine (or CI) where workerd runs.

### First client check (claude.ai, 2026-11-29)

Connected as the custom connector `stockroom-step02`. "Save a note: Karachi
Foods wants the new price list by Friday." routed to `create_note` and came back
with the id; "What notes do we have about Karachi Foods?" routed to `list_notes`
and returned the two Karachi Foods notes, newest first. The tool names and
descriptions did the routing, so the design brief worked without any prompt
engineering in the chat.

Same connector in ChatGPT (developer mode): "Save a note: Lahore Traders wants a
call on Monday." routed to `create_note` ("Note saved successfully!") and the
follow-up list returned "1 note found" for Lahore Traders, so the structured
output survives both clients.

## Try these in Claude and ChatGPT

Connect the deployed URL as a custom connector (claude.ai: **Settings →
Connectors → Add custom connector**; ChatGPT: **Settings → Apps & Connectors →
Advanced → Developer mode → Add custom connector**), then check the model picks
the right tool each time:

1. "Save a note: Karachi Foods wants the new price list by Friday." → `create_note`
2. "What notes do we have about Karachi Foods?" → `list_notes` with `customer`
3. "Show me everything that was noted this week." → `list_notes` without a filter
4. "Delete the note about the Friday price list." → `list_notes`/`get_note` first, then `delete_note`
5. "Read note 958d30a8-aecf-469d-b6c0-473ceea19562." → `get_note`

Save a screenshot of the notes tools working in each client here as `claude.png`
and `chatgpt.png` (crop out anything private).

## Commit, tag and push (terminal, no GitHub Desktop)

```bash
cd ..
git status
git add step-02-tool-design
git commit -m "step-02: notes toolset with KV storage, annotations and structured output"
git tag step-02-done
git push origin main --tags
```

If the push is rejected because the bootcamp repo added commits, merge first
(never rebase, the step-01 tag is already published):

```bash
git fetch origin
git merge origin/main --no-edit
git push origin main --tags
```

## Reflection

- **What I learned:** I learned that the model chooses a tool from its name and description, so they need to say clearly when to use it and when not to. Tight schemas and annotations like `destructiveHint` also make tools safer.
- **What was hard, and how I got past it:** `npm test` and the full `wrangler types` command crashed again on Windows because of the `workerd` bug. I ran `tsc` on its own, updated the `NOTES` binding type by hand, and tested the deployed server with Node `fetch`.
- **What I will learn next on my own:** I will learn to set up GitHub Actions (CI), so my Vitest tests can run on Linux.
