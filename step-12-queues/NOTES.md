# Step 12 — Background work with Queues

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 12's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built (code only)

- `src/csv-import.ts`: CSV parsing, header and size limits (200,000 chars, 5,000 rows), per-row validation, batches of 50, and `importOrderId` (derived from import id + row number, so a re-delivered message creates nothing new). Pure and unit-tested.
- `src/import-tools.ts`: `bulk_import_orders` (records the import in Neon, queues batches wrapped in the tenant envelope, returns the import id at once) and `get_import_status` (own imports only, failures summarized to 10).
- `src/import-consumer.ts`: the `queue()` handler. Validates the envelope; checks the import belongs to that company and user; **re-checks the user's membership and role in D1 right before writing** (marks the import `refused` with a reason if gone); validates rows; writes through the tenant router with RLS; records each row in `import_rows`; recounts totals instead of incrementing, so retries are safe.
- `db/migrations/0011_imports.sql`: `imports` and `import_rows` with forced RLS.
- `wrangler.jsonc`: producer `ORDER_IMPORTS`, consumer on `order-imports` (batch 10, 5 s, 3 retries) with dead-letter queue `order-imports-dlq`.
- `data/sample-orders.csv`: 7 rows, 4 deliberately bad (non-numeric quantity, unknown customer, unknown product, impossible date).
- Typecheck passes; the CSV rules were also run in Node.

## Retry rules

- Bad row (validation or unknown customer/product): permanent, recorded as failed, message succeeds.
- Malformed message or unknown import: permanent, acknowledged and logged (nothing to record against).
- Database/network error: transient, `message.retry()` with a delay; after 3 retries the message goes to the dead-letter queue.

## Looking ahead: file uploads

Today the CSV travels as text inside the tool call, so it passes through the model's context (hence the 200 KB limit). With MCP's experimental File Uploads extension, the server would return an upload target instead (a pre-signed URL to Cloudflare R2 under a key like `org:<orgId>:imports/<importId>.csv`), the client would send the file straight there, and `bulk_import_orders` would take the stored file's key instead of the text. The queue, consumer, status tool and idempotency would not change.

## Authority at run time (tested)

The consumer asks `authorityNow` (`src/authority.ts`) whether the user who started the import is still a member with an allowed role, right before it writes anything. If not, the import is marked refused with a reason and nothing is written. `tests/import-authority.spec.ts` changes the user's membership after the work is queued and checks the next look sees it: a removed user is refused ("no longer a member"), a user demoted to `viewer` is refused, a member of another company cannot authorise work in this one, and a current member is allowed. These run against the real test D1 database in CI. The consumer's Neon writes are not exercised in CI (no Neon there); that part was checked by hand through the live import (`claude.png`: 3 of 7 imported, 4 failed with reasons).

## Screenshots

- `chatgpt.png`: the same import in ChatGPT: 7 rows, 3 imported and 4 failed, as expected.

## Still to do by hand

1. `wrangler queues create order-imports` and `order-imports-dlq`; own D1 id; Neon branch `step-12`; migrations; deploy.
2. Import `data/sample-orders.csv` in Claude/ChatGPT; expect 3 done, 4 failed with reasons.
3. Look at both queues in the dashboard. Test: remove the user mid-import and see it refused.

## Reflection

- **What I learned:** I learned that long work like a bulk import should go to a queue, with the tool returning an import id right away. A message can be delivered more than once, so writes must be idempotent.
- **What was hard, and how I got past it:** Failures needed different handling: a bad row should not be retried, but a database or network error should. Bad rows are recorded with a reason, while temporary errors are retried and go to a dead-letter queue after 3 retries. The live import gave 3 imported and 4 failed, as expected.
- **What I will learn next on my own:** I will learn to upload files to Cloudflare R2, so large CSVs do not have to pass through the model's context.
