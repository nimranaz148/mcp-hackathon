# Step 04 — Authorization with Better Auth and D1 (notes)

Live server: **https://learn-mcp-step-04.stockroom-nimra.workers.dev/mcp**

Deployed `learn-mcp-step-04`, version id `c4e6fbd8-0d6d-4483-ba11-122fe97b453b`
(the earlier ones, `40e86154-…` and `221812aa-…`, were replaced by a sign-in
page fix and then by the ChatGPT scope fix below). Upload 3679.52 KiB, gzip
643.51 KiB. Steps 01 to 03 are untouched and still live.

Auth database: D1 `learn-mcp-step-04-auth` (`28c39699-09c8-43ce-8d1f-d3e8484b7175`).
Notes: KV `36730e8e925646c4be8817a278497e3c` (its own namespace, so step 03's
notes stay separate). `BETTER_AUTH_SECRET` is a Worker secret, generated locally
and never written to the repo.

## What this step adds

The notes server from steps 2 and 3, now behind OAuth:

| Piece | What it does |
| --- | --- |
| `@better-auth/mcp` (`mcp()`) | OAuth 2.1 authorization server for MCP: discovery, authorize, token, refresh, RFC 9728 protected-resource metadata |
| Better Auth `jwt` plugin | Owns the signing key and publishes `/api/auth/jwks`, which `/mcp` verifies tokens against |
| `organization` plugin | Organization, member and invitation tables: every user belongs to a company with a role |
| `requireMcpAuth` | Wraps `/mcp`: verifies signature, issuer, audience and expiry; answers 401 + `WWW-Authenticate` so Claude and ChatGPT start the flow |
| `src/tenant.ts` | Turns verified claims into `{ userId, orgId, role }` by re-reading the member row on **every** request |
| `/sign-in`, `/consent` | Two small server-rendered pages the OAuth flow needs, because MCP clients do not host them |

Tools: `list_notes`, `get_note`, `create_note`, `delete_note` (now per-user) and
the new admin-only `list_company_members`. Resources and the `summarize_notes`
prompt carry over, scoped to the caller.

## Files

| File | Purpose |
| --- | --- |
| `src/auth.ts` | `createAuth(env)`: Better Auth + jwt + mcp + organization, the personal-company hook, the `org_id` token claim |
| `src/tenant.ts` | `resolveTenant` (company from the token, role from D1), `isAdmin`, `orgPrefix` |
| `src/pages.ts` | Sign-in and consent pages, sign-in handler, consent handler, signed-query helpers |
| `src/index.ts` | Routes (`/api/auth/*`, `/.well-known/*`, `/mcp`, `/sign-in`, `/consent`), the five tools, the protected handler |
| `src/notes-store.ts` | KV storage, now keyed `org:<orgId>:user:<userId>:note:<id>` |
| `src/resources.ts` | `note://{id}` template, scoped to the caller's prefix |
| `src/prompts.ts` | `summarize_notes` (unchanged) |
| `migrations/0001_auth.sql` | D1 schema: 15 tables from Better Auth + jwt + mcp + organization |
| `scripts/generate-auth-sql.mjs` | One-off generator that produced the migration (see below) |
| `test/tenant.spec.ts` | Tenant resolution, role mapping, removal, key scoping, and the 401 challenge |

## Design decisions

- **The company comes from the token, the role from the database.** Tokens carry
  `org_id`, added by `customAccessTokenClaims` when the token is minted. The role
  is *not* a claim: `resolveTenant` reads the `member` row on every request, so a
  demotion or removal takes effect on the next call without waiting for a token
  to expire. That is exactly what the book (18.9) and the bootcamp's tenancy
  rules ask for.
- **Why `customAccessTokenClaims` instead of a consent reference.** The provider
  can tie consent to a company through `postLogin.consentReferenceId`, but that
  requires an extra "choose a company" page. In this step every user has exactly
  one company (created on their first sign-in), so the claim is taken from the
  membership row. Step 7 introduces real company selection.
- **Dynamic Client Registration instead of Client ID Metadata Documents.** The
  2026-07-28 spec prefers CIMD, but its fetch transport must resolve a hostname
  once, reject special-use addresses and pin the connection — guarantees a Worker
  cannot provide, since Workers give no way to inspect the resolved IP. DCR is
  deprecated in the spec yet still allowed, and it is what Claude and ChatGPT fall
  back to, so `allowDynamicClientRegistration` stays on with a default scope list.
  `@better-auth/cimd` is therefore *not* in `package.json`.
- **`email` is in the client registration default scopes.** The provider's
  discovery document advertises `openid profile email offline_access`, and
  ChatGPT requests *every* advertised OIDC scope by default. A scope that is
  advertised but missing from `clientRegistrationDefaultScopes` is refused with
  `invalid_scope`, and ChatGPT reports that as "The MCP server denied access."
  Adding `email` to that list fixed the connection; no code above the config
  changed.
- **A personal company on first sign-up.** The `user.create.after` hook inserts an
  organization and an `admin` membership with raw SQL, because the plugin's
  endpoints need a session that does not exist yet inside that hook.
- **A plain HTML sign-in and consent page.** No React, no build step: the step is
  about OAuth, and both pages must work inside whatever browser the client opens.
  Client names come from the client, so they are HTML-escaped and never trusted.
- **Custom D1 migration instead of the Better Auth CLI.** `@better-auth/cli` is
  still published at 1.4.21 and does not know `@better-auth/mcp`. The generator
  script reads Better Auth's own `getSchema()` for the installed 1.7.29 with the
  same plugins and emits SQLite DDL. Re-run it if a plugin's schema changes:

  ```bash
  node scripts/generate-auth-sql.mjs > migrations/0001_auth.sql
  ```

## Verification

`npx tsc --noEmit` is clean. The full OAuth flow was driven against the deployed
Worker with a Node script (dynamic registration → authorize → sign-up → consent →
token → MCP calls), because `npm test` and `npm run dev` cannot run on this
Windows machine: workerd crashes on startup (`thread 'main' has overflowed its
stack`, `0xc0000005`), a known Cloudflare bug on Windows.

| Check | Result |
| --- | --- |
| `/.well-known/oauth-protected-resource` | `resource: https://learn-mcp-step-04…/mcp`, authorization server listed |
| `POST /mcp` with no token | `401`, `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"` |
| `POST /api/auth/oauth2/register` | `201`, client id issued |
| `GET /api/auth/oauth2/authorize` | redirects to `/sign-in` with the signed query |
| `/sign-in` page | carries the signed `oauth_query` in the form |
| Sign-up through the form | `303` to `/consent` (the plugin continues the flow) |
| `/consent` | renders the client name, allow/deny |
| Consent accepted | `303` to `redirect_uri?code=…&state=…&iss=…` |
| Token exchange (PKCE S256, `resource`) | `Bearer` token issued |
| Access token claims | `org_id` present, `aud` includes `…/mcp` |
| `tools/list` with the token | 5 tools |
| `create_note` → `list_notes` → `delete_note` | all work |
| `list_company_members` as admin | `count=1` |
| Second user `list_notes` | `0` notes; `get_note` on user A's id → error; A's text absent |
| Second user demoted to `member` in D1 | `list_company_members` → "Only company admins can list company members…", with the same token |

The last two rows are the tenant isolation proof: B's token never sees A's note,
and the role is re-read, not taken from the token.

## Single sign-on and Enterprise-Managed Authorization

SSO is optional in this step and is **not** built here: it needs a test identity
provider (Okta developer account or Microsoft Entra ID) plus the
`@better-auth/sso` plugin, and the submission checklist does not require it.

The difference from Enterprise-Managed Authorization matters, though:

- **SSO** happens on *our* sign-in page. The user is redirected to their
  company's IdP, proves who they are, and comes back to our `/sign-in` flow. The
  person still clicks consent, and our server still decides what they may do.
- **Enterprise-Managed Authorization (EMA)** removes the person from the loop. An
  administrator authorizes the MCP client once, and the company's IdP gives the
  client an ID-JAG (an identity assertion). Our auth server would trade that for
  an ordinary, resource-bound token.

To accept an ID-JAG, an auth server must: fetch the IdP's published keys (JWKS)
and verify the assertion's signature; check `iss` (the expected IdP), `aud` (this
server) and `exp`/`iat`; map the assertion's `sub` — and its email, for accounts
that already exist — to a user and a company; then issue its own token for
`/mcp`. Better Auth 1.7.29 has no EMA plugin yet, so this stays a note rather
than an implementation.

## Running it yourself

```bash
cd step-04-auth
npm install
npx wrangler d1 migrations apply learn-mcp-step-04-auth --local   # local dev database
npm run dev
```

`.npmrc` sets `legacy-peer-deps=true`. Better Auth lists optional peers (expo,
drizzle, react-dom) that npm 11 tries to resolve and then reports as a conflict,
even though this Worker uses none of them; without the setting a fresh
`npm install` stops with `ERESOLVE`.

For a fresh account, the production setup is:

```bash
npx wrangler d1 create learn-mcp-step-04-auth        # copy the database_id
npx wrangler kv namespace create NOTES_STEP4         # copy the id
npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"  # secret value
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler deploy
```

Put your own Worker URL in `BETTER_AUTH_URL` (wrangler.jsonc) **before**
deploying: Better Auth uses it as the OAuth issuer, and a wrong value makes every
token fail the audience check.

## Testing in the clients

Both clients start the OAuth flow themselves: their first call to `/mcp` gets a
`401` with a `WWW-Authenticate` challenge, and the client opens **our** sign-in
page. You never open that page by hand.

### ChatGPT

1. In a desktop browser go to <https://chatgpt.com/plugins> (the add screen does
   not exist on mobile), select **+**, then **Add custom MCP server**.
2. Name it `step-04.stockroom`, description optional.
3. **Connection:** `https://learn-mcp-step-04.stockroom-nimra.workers.dev/mcp`
   (Server URL, not Tunnel).
4. **Authentication: choose `OAuth`** (not "No authentication"). Leave the
   client ID and client secret **empty**: ChatGPT registers itself through our
   `registration_endpoint` (DCR) on the first connection. "No authentication"
   makes ChatGPT call `/mcp` with no token, which our server answers with `401`,
   and ChatGPT shows it as "The MCP server denied access."
5. Tick **I understand and want to continue**, then **Create as a plugin**, and
   review the tool list it discovers.
6. **Install** the plugin, open a new chat, type `@` and pick it. On the first
   tool call ChatGPT opens a pop-up with our sign-in page
   (`…workers.dev/sign-in`). Create an account or sign in; the consent page comes
   next, naming ChatGPT; then the pop-up closes and the tool runs.
7. Ask: "Save a note: Karachi Foods wants the price list by Friday", then "What
   notes do we have about Karachi Foods?"

### Claude

Same idea: add `https://learn-mcp-step-04.stockroom-nimra.workers.dev/mcp` as a
custom connector (from the account settings, not inside a chat), then sign in when
it asks. No client ID or secret to fill in.

### Isolation check with a second account

1. Sign in with a second account (another email) and check that the first
   account's notes are invisible.
2. Ask the second account to "list the company members" — it is allowed, because
   a fresh account is the admin of its own new company. To see the refusal, demote
   that account to `member` in D1 first, then repeat with the same token.

### What ChatGPT actually showed

- `chatgpt.png` — the plugin `step-04.stockroom` called from a chat:
  "save a note: Karachi Foods wants the price list by Friday" → *Note saved
  successfully!* with the Karachi Foods card (deadline Friday, saved 2 Dec 2026),
  so the OAuth token, the tenant and the KV write all worked through ChatGPT.
- `chatgpt-sign-in.png` — our `/sign-in` page opened by ChatGPT itself from the
  authorize redirect (`redirect_uri=https://chatgpt.com/connector_platform_oauth_…`),
  which is the proof that the client found the metadata and started the flow.

The password field shows dots only, so nothing secret is in the images.

### What Claude actually showed

- `claude.png` — the same server added as a custom connector in claude.ai (named
  `-step-04.stockroom`), with "save a note: Karachi Foods wants the price list by
  Friday". Claude called *Save an account note* with `Customer: Karachi Foods` and
  the note text, got the saved note back (customer, created time, id) and answered
  *Saved: "Karachi Foods wants the price list by Friday." Friday is December 4.*
  So the same OAuth token and the same tenant work from Claude as from ChatGPT.

Both clients went through the full flow themselves — metadata discovery, dynamic
client registration, our `/sign-in` page and the token exchange — so this step is
now verified by screenshots in both clients and by the Node OAuth and isolation
scripts.

## Commit, tag and push (terminal, no GitHub Desktop)

```bash
cd ..
git add step-04-auth
git commit -m "step-04: OAuth with Better Auth, D1 auth database and per-user notes"
git tag step-04-done
git push origin main --tags
```

## Project defence

**Not recorded.** This is a milestone step, but I did not record the defence video (no link to add here). It is not claimed anywhere in this repository.

## Reflection

- **What I learned:** I learned that the company comes from the token, but the role is read from the database on every request. So if a user is demoted or removed, it takes effect on the very next call.
- **What was hard, and how I got past it:** ChatGPT showed "The MCP server denied access" because the `email` scope was advertised but missing from `clientRegistrationDefaultScopes`. Adding `email` to that list fixed the connection.
- **What I will learn next on my own:** I will learn how single sign-on (SSO) works by connecting a test identity provider with the `@better-auth/sso` plugin.
