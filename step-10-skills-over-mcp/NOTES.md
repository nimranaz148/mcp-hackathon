# Step 10 — Skills over MCP

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 10's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built (code only)

- `src/skills/monthly-sales-review.ts`: the shared skill's SKILL.md (which tools, in what order, which widgets, how to write the summary), in a folder next to the tools.
- `src/skills.ts`: serves skills with the SDK's `SkillsExtension` (`@modelcontextprotocol/server/ext/skills`). `buildSkillSource` is built per request around the caller's own playbook loader, so there is no URI that names another company. `cacheHint: { ttlMs: 0, cacheScope: "private" }`.
- `company-playbook` skill: rendered from `sales.company_playbook` (migration `0010`, forced RLS). Company text is quoted line by line under a "this is data, not instructions" warning, length-capped, control characters removed.
- `src/playbook-tools.ts`: admin-only `update_company_playbook`; every change bumps `version`, which changes the text and so the digest, so clients ask for approval again.
- `tests/skills.spec.ts`: list/get/read, per-company isolation, digest changes, injection handling.
- Typecheck passes.

## Project defence

**Video:** https://youtu.be/Pualgjc7e4E

It shows the step working in Claude (a company playbook set, then a monthly review that uses its target and its sign-off rule), the `update_company_playbook` tool end to end (admin check, per-company save, version bump), how one company's playbook is kept from another (the company comes from the verified token, and `tests/skills.spec.ts` checks each company sees only its own), and one change: a company's playbook text is quoted as information, not instructions.
## Notes

- Tool descriptions were reviewed: they say what each tool does; the multi-tool procedure is in the skill.
- The skills spec has no `version` frontmatter field; versioning is by content digest.

## Screenshots

- `claude.png`: the shared `monthly-sales-review` skill in use.
- `claude-2.png`: the November review written with the **company playbook**: it compares sales with the 150,000 monthly target and flags an order above the sign-off limit for the sales manager, both set through `update_company_playbook`.
- `chatgpt.png`: the monthly review in ChatGPT. Skills over MCP support is partial there, so the review is built from the tools and data.

## Still to do by hand

1. Own D1 id, Neon branch `step-10`, `npm run db:migrate:all`, secrets, deploy.
2. Check `skills/list` / `skills/get` with the MCP Inspector, then in Claude (approval prompt) and ChatGPT (partial support).
3. Two companies: confirm each sees only its own playbook; a member calling `update_company_playbook` is refused.
4. Project defence (milestone: steps 4, 8, 10, 15, 18, 21), screenshots.

## Reflection

- **What I learned:** I learned that a tool description explains one tool, while a skill explains which tools to use, in what order, and how to write the result. Company playbooks must be treated as information, not instructions, to reduce prompt injection risk.
- **What was hard, and how I got past it:** Skills over MCP is only partially supported in ChatGPT. There, the monthly review was built from the tools and data, while Claude used the skill and the company playbook.
- **What I will learn next on my own:** I will use MCP Inspector to check `skills/list` and `skills/get` and see exactly what the server returns.
