# Step 08 — Semantic search with pgvector

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 08's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built (code only)

- `src/retrieval.ts`: pure logic shared by the Worker, the scripts and the tests: passage splitter (one passage per numbered rule, with line number), cosine, dimension check, the deterministic test embedder, abstain thresholds, and `evaluateRetrieval`.
- `src/embed.ts`: `embed()` through the `AI` binding (`@cf/baai/bge-m3`, 1,024 dims); `EMBEDDER=test` swaps in the test embedder.
- `src/search-tools.ts`: `search_sales_policy` (cites document + line, abstains below the threshold), `find_products`, admin-only `add_policy_document`.
- `db/migrations/0008` (pgvector, `policy_documents`, `policy_passages`, product description + embedding, forced RLS) and `0009` (HNSW indexes).
- `data/policies/pack-a|pack-b`: two companies' policies (pack b has the lower discount limit); `data/product-descriptions.json`.
- `scripts/embed.mjs` (`npm run embed`) and `scripts/eval-retrieval.mjs` (`npm run eval:retrieval`).
- `evals/retrieval.json`: 12 questions, 6 per company, one off-topic each.
- `tests/retrieval.spec.ts` and `tests/tenancy/search.live.spec.ts`.

## Project defence

**Video:** https://youtu.be/I8g-z4aPod4

It shows the step working in Claude (a cited policy answer and an abstention), the `search_sales_policy` tool end to end, how a company's policies are kept apart (`org_id` and row-level security in migration 0008), and one change: the tool's description tells the model to say the policies do not cover a question instead of answering from general knowledge.
## Retrieval results (what was measured, said plainly)

| Run | Embedder | Found in top three | Correct abstentions | Threshold |
| --- | --- | --- | --- | --- |
| `npm run eval:retrieval` (CI and local) | deterministic test embedder (word overlap, no network) | **10/10** | **2/2** | **0.22** |
| `npm run eval:retrieval -- --real` | bge-m3 on Workers AI | **not run** | **not run** | `THRESHOLDS.real` = 0.5, an untuned default |

The test embedder is a stand-in so CI needs no network; it says the splitter, ranking, threshold and abstain logic work, **not** how the real model behaves. The real-model run needs a Cloudflare API token with Workers AI access (`CF_ACCOUNT_ID`, `CF_API_TOKEN`) and was not done.

**What the live server uses.** The staging Worker runs with `EMBEDDER=test`, and the demo company's policies and product descriptions were loaded with the same test embedder, so questions and passages use the same "model" (they must). In Claude and ChatGPT the policy answers cite the right document and line (`claude.png`, `chatgpt.png`). To move to bge-m3: remove `EMBEDDER` from the staging vars, re-run `npm run embed -- --org <id> --pack a --real`, run `npm run eval:retrieval -- --real`, tune `THRESHOLDS.real`, and record the numbers here.

- `tsc --noEmit` passes.
## Screenshots

- `claude.png` and `chatgpt.png`: a policy question answered from the company's own policies, citing document and line (Discount policy, line 2).
- `claude-2.png` and `chatgpt-2.png`: a question the policies do not cover (the warehouse dress code): the tool abstains and the assistant says the policies do not cover it instead of answering from general knowledge.

## Still to do by hand (credentials, deploy, accounts)

1. Own D1 database id in `wrangler.jsonc` (still step 6's), Neon branch `step-08`, `npm run db:migrate:all`.
2. `npm run embed -- --org <orgId> --pack a --real` (and `--pack b` for the second company); needs `CF_ACCOUNT_ID` and `CF_API_TOKEN`.
3. Run `npm run eval:retrieval -- --real`, tune the threshold, record the numbers above.
4. Run `EXPLAIN` on a search and note whether the HNSW index is used at this size (expect a Seq Scan).
5. Deploy, test in Claude and ChatGPT, record the project defence, add screenshots.

## Reflection

- **What I learned:** I learned that a policy search tool should either cite the document and line, or abstain when the policies do not cover the question. A fixed question set also helps check that ranking and abstaining still work.
- **What was hard, and how I got past it:** I could not run the real `bge-m3` evaluation because it needs a Cloudflare API token with Workers AI access, which was not set up. I used the deterministic test embedder to check the logic, so the real model's quality is still untested.
- **What I will learn next on my own:** I will run the evaluation with `bge-m3` and tune the threshold on real results.
