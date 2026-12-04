# DISTRIBUTION.md: getting listed in Claude's and ChatGPT's directories

Status: **not ready to submit yet.** Everything marked [ ] is still to do; the section "What is still missing" lists the blockers.

## 1. Claude connector directory (from the build-mcp-app skill's directory checklist)

| Requirement | Status |
| --- | --- |
| **Auth**: OAuth (DCR or CIMD) or authless. No static bearer tokens | [x] OAuth through Better Auth, DCR enabled (CIMD not possible on Workers, see step 4) |
| **Tool annotations**: `annotations.title` plus hints on every tool | [x] `secure.ts` copies each tool's `title` into `annotations.title`; `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` are set per tool |
| **Tool names** at most 64 characters, snake case | [x] all names are short snake_case (`tests/security.spec.ts` style check can be added) |
| **Widget layout**: inline height at most 500 px, no nested scroll, 44 px touch targets, AA contrast in both themes | [ ] check by eye in both clients; buttons use 6 px padding (about 32 px high): raise to 44 px for touch before submitting |
| **Theming**: transparent background, `color-scheme` meta, host tokens | [x] `html, body { background: transparent }` and `<meta name="color-scheme" content="light dark">` in every widget; [ ] adopt the host's CSS variables with `applyHostStyleVariables` |
| **External links** use `app.openLink` and declared origins | [x] the upgrade button uses `app.openLink`; [ ] add `https://checkout.stripe.com` to the connector's *Allowed link URIs* |
| **Helper tools** that only a widget calls carry `_meta.ui.visibility: ["app"]` | [x] none: every tool is useful to the model |
| **Screenshots**: 3 to 5 PNGs, at least 1000 px wide, cropped to the app response | [ ] OrdersTable, SalesDashboard, OrderForm, TaskStatus, PlanStatus |
| **Abuse protection** on a public endpoint | [x] per-user rate limits and plan limits; [ ] IP-level limits in front of the OAuth endpoints (Cloudflare rate-limiting rules) |

## 2. ChatGPT (custom MCP server in Plugins, and OpenAI's submission guide)

Read OpenAI's current plugin submission guide before submitting; it changes. The server avoids ChatGPT-only APIs (no `window.openai`), so the same build serves both. What to prepare:

- [ ] A public HTTPS `/mcp` URL on the custom domain (production environment, step 18).
- [ ] OAuth that completes in ChatGPT's flow (tested in `chatgpt-sign-in.png` from step 4) with the redirect URIs ChatGPT uses.
- [ ] Tool descriptions that make ChatGPT pick the right tool (the eval set from step 17 and the dashboard set from step 19, run in ChatGPT, recorded in NOTES.md).
- [ ] Widgets checked in ChatGPT: rendering, theming, tool callbacks, error states (TEST-PLAN.md section 2).
- [ ] The same privacy policy and terms URLs (below), a support contact, and screenshots.

## 3. Reviewer access (test account plan)

Reviewers must be able to use every tool without contacting you.

- [ ] A **demo company** with sample data (`npm run db:seed -- <orgId>`), on the **Business** plan so no limit interrupts the review.
- [ ] Two reviewer logins, one **admin** and one **member**, with the passwords in the submission form only (never in the repo).
- [ ] A note saying what each login can do (admins: settings, invite, remove, reports, plan; members: read and create orders).
- [ ] A separate **Stripe test-mode** price so a reviewer can try an upgrade with the test card, or a note that payment is skipped for the demo company.
- [ ] A reset script or note: the demo company's data is re-seeded before each review.

## 4. Privacy policy (DRAFT, have it reviewed before publishing)

> **Stockroom privacy policy (draft).**
> **What we collect.** Account details (name, email), the business data you put into the service (customers, products, orders, policy documents, settings), and technical records of how the service is used (which tool was called, when, by whom, how long it took, and whether it worked; never the content of requests or results).
> **How we use it.** To provide the service to your company, keep one company's data separate from every other company's, enforce plan limits, bill you, secure the service and fix problems.
> **Who sees it.** Only people in your company, according to their role. We do not sell data. Service providers process it for us: Cloudflare (hosting), Neon (database), Stripe (payments; card details go to Stripe and never reach us), and the AI service you connect (Claude or ChatGPT), which receives the results of the tools you ask it to run.
> **Where and how long.** In the regions of those providers. Audit records are kept for [N days]. When your company closes, its data is deleted within [N days].
> **Your rights.** Ask us to export or delete your data at [support email].
> **Contact.** [name, address, email].

## 5. Terms of service (DRAFT, have it reviewed before publishing)

> **Stockroom terms (draft).** The service is provided to companies, who are responsible for their users and for the data they enter. Admins control who has access. Plans, limits and prices are as described in the service; subscriptions renew monthly until cancelled, and you can cancel at any time (access continues to the end of the period). You must not use the service unlawfully, try to reach another company's data, or overload it. AI output can be wrong: check it before acting, especially before sending money or removing access. We may suspend a company that breaks these terms. The service is provided as is, and liability is limited to the fees paid in the previous 12 months, to the extent the law allows. These terms are governed by the laws of [jurisdiction].

## 6. What is still missing before submitting

1. A real **custom domain**, production deployed, and the screenshots.
2. **Privacy policy and terms** reviewed (ideally by a lawyer), published at stable URLs, with real contact details and retention periods filled in.
3. **Widget touch targets** and the host CSS variables (section 1).
4. **Stripe live mode** (business verification) if reviewers should be able to pay; otherwise test mode for the demo company only.
5. **Email verification** for invitations (the known gap in TENANCY.md and SECURITY.md): reviewers may well probe it.
6. The **demo company, reviewer accounts and reset routine** (section 3).
7. A **support contact** and a status page or at least a monitored mailbox.
8. The extension steps (Skills, Tasks, Events) are Beta: say in the listing which clients support them, and that every feature has a plain-tool fallback.