# RELEASE.md: how this server ships

## Environments

| | dev | staging | production |
| --- | --- | --- | --- |
| Worker | `learn-mcp-step-20-dev` (local only) | `learn-mcp-step-20-staging` | `learn-mcp-step-20` (+ custom domain) |
| Deployed by | `npm run dev` | CI on every merge to `main`, or `npm run deploy:staging` | CI after a person approves, or `npm run deploy:production` |
| D1 / KV / queues / Workflow / Durable Objects | local | its own, names end `-staging` | its own |
| Neon | the step branch | a `staging` branch | the `production` branch |
| Secrets | `.dev.vars` | `wrangler secret put <NAME> --env staging` | `... --env production` |
| Users | you | **test** users in a **test** company | real customers |

No resource is shared between environments, so a migration or a test can never reach production by mistake. There is no plain `npm run deploy`: it refuses.

## Versioning and the changelog

- Version = the git tag `release-YYYY-MM-DD-N` on the commit that shipped, and `step-NN-done` for the bootcamp's own tags.
- Keep `CHANGELOG.md` (one line per user-visible change: tools added, descriptions changed, migrations). A change to a **tool name, input schema or description** is a user-visible change: it changes what the model does.
- Migrations are numbered files that only move forward and are written to be **backward compatible** (add a column, never rename or drop in the same release), so the previous version still works while the new one rolls out and after a rollback.

## Release checklist

1. [ ] `npm test`, type-check and `npm run eval:retrieval` pass (CI does this).
2. [ ] New migrations: `npm run db:migrate:staging`, and `npm run db:migrate:all` for dedicated tenant databases.
3. [ ] Deploy to staging (CI). `npm run smoke -- <staging url>` is all ok.
4. [ ] `npm run evals -- --min 0.9` against staging passes (CI blocks the release otherwise).
5. [ ] Run the changed rows of `TEST-PLAN.md` by hand in claude.ai and ChatGPT.
6. [ ] Write the changelog line.
7. [ ] **Approve** the production job in GitHub (the manual gate), then `npm run db:migrate:production` if there are migrations (before the deploy, since migrations are backward compatible).
8. [ ] Smoke test production (CI does it).
9. [ ] Tag the release.

## Gradual rollout

Cloudflare can send a share of traffic to a new version: `wrangler versions upload --env production`, then `wrangler versions deploy` choosing, say, 10% new / 90% old, watch for 10 to 15 minutes, then 100%. Use it for any release that changes a tool's schema, the database migration, or auth. For small description edits, a direct deploy is fine.

## What to watch after a release (see OBSERVABILITY.md)

For 30 minutes after each release, in Workers Logs:

- `event = "tool_call"` with `outcome = "error"`: should stay at the usual level, and no new `errorType`.
- `outcome = "denied"` per user: a spike means a scope or rate-limit change broke a client.
- `span = "db.transaction"` p95: should not rise.
- The dead-letter queues `order-imports-dlq-*` and `sales-events-dlq-*`: must stay empty.
- A real tool call from Claude and from ChatGPT.

## Rollback

1. **Code:** in the dashboard (Workers -> the production Worker -> Deployments) roll back to the previous version, or `wrangler rollback --env production`. Takes seconds.
2. **Then check:** `npm run smoke -- <production url>` and one tool call from each client.
3. **Database:** because migrations are backward compatible, the previous code works on the new schema, so you normally roll back **only the code**. If a migration itself was wrong, restore the Neon branch to a point just before it (Neon point-in-time restore) and write a new migration that fixes it; never edit an applied migration.
4. **Secrets:** a rotated secret rolls forward, not back (see SECURITY.md).
5. Write what happened in `CHANGELOG.md`.

## Practice rollback (do it once on staging)

1. Deploy a harmless change (for example change a tool description) to staging.
2. Note the new version id in Deployments.
3. Roll back to the previous version with `wrangler rollback --env staging`.
4. Run `npm run smoke -- <staging url>` and confirm the old description is back.
5. Record the time it took here: ____ seconds.