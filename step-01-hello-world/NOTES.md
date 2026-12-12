# Step 01: Hello World — My Notes

**Live `/mcp` URL:** <https://learn-mcp-step-01.stockroom-nimra.workers.dev/mcp>

Deployed on 29 November 2026. Version ID `d6b90c5d-b82b-4789-94f0-8f388e1b8919`,
1233.90 KiB uploaded (213.25 KiB gzip), Worker startup time 159 ms.
workers.dev subdomain for the account: `stockroom-nimra`.

## What is in this folder

| File | What it does |
| --- | --- |
| `src/index.ts` | The whole server: a `createServer()` factory that registers `greet` and `get_time`, and one `createMcpHandler` created at module level that calls that factory per request. |
| `wrangler.jsonc` | Worker name `learn-mcp-step-01`, entry point, `compatibility_date` 2026-11-28, no `nodejs_compat` (Node.js compatibility is on by default from 2026-08-04). |
| `tsconfig.json` | Type-checking only (`noEmit`), `moduleResolution: "bundler"`, `isolatedModules`. Wrangler does the bundling. |
| `vitest.config.ts` | Runs tests inside the Workers runtime through `@cloudflare/vitest-plugin`. |
| `test/stateless.spec.ts` | 20 concurrent `greet` calls with 20 different names; each reply must carry its own name and no other. |
| `worker-configuration.d.ts` | Generated `Env` type (see the workerd note below). |

## Commands

```bash
cd step-01-hello-world
npm install

npm run dev        # local Worker at http://localhost:8787/mcp
npm run typecheck  # wrangler types && tsc
npm test           # vitest, inside the Workers runtime
npm run deploy     # wrangler deploy (needs `npx wrangler login` first)
```

Inspector (once the local server runs): `npx @modelcontextprotocol/inspector`, then point it at
`http://localhost:8787/mcp`, list tools and call `greet` and `get_time`.

## ⚠️ Blocker on this machine: workerd crashes on Windows

`npm run dev` and `npm test` both fail here before any of my code runs:

```text
X [ERROR] There was an access violation in the runtime.
thread 'main' (11688) has overflowed its stack
*** Received structured exception #0xc0000005: access violation
```

- `workerd --version` works on its own (`workerd 2026-11-27`), and `npm run deploy --dry-run`
  bundles fine (1233.92 KiB, gzip 213.26 KiB). Only **starting** the runtime fails, which is
  what `wrangler dev` and the Vitest Workers pool both do.
- This is a known upstream bug on Windows, not a problem in this step's code:
  <https://github.com/cloudflare/workerd/issues/4668> and
  <https://github.com/cloudflare/workerd/issues/7581>.
- Things worth trying, in order: install the latest Microsoft Visual C++ Redistributable
  (x64) and retry; run the step on WSL2, macOS or Linux; or deploy and test against the live
  Worker instead of a local one.
- Because of this, `wrangler types` cannot generate the **runtime** half of its types either,
  so `typecheck` was run as `npx wrangler types --include-runtime false && npx tsc` here, with
  `@cloudflare/workers-types` pinned in `devDependencies` to supply `ExportedHandler`,
  `ExecutionContext` and the rest. On a machine where workerd starts, `npm run typecheck`
  works as written and `@cloudflare/workers-types` can be dropped.

### How the code was verified without the runtime

The Worker was bundled with esbuild (`esbuild src/index.ts --bundle --format=esm
--platform=node`) and called from plain Node with a real `Request` — the MCP handler itself is
ordinary JavaScript, so this exercises the same code path. Results:

| Check | Result |
| --- | --- |
| `tools/list` | `greet`, `get_time` |
| `greet` with `Ayesha` | `Hello, Ayesha! This reply came from learn-mcp-step-01 on Cloudflare Workers.` |
| `get_time` with `Asia/Karachi` | `Sunday, 29 November 2026 at 04:58:23 GMT+5 (Asia/Karachi)` |
| `get_time` with `Mars/Olympus` | `isError: true` and a message naming the problem |
| 20 concurrent `greet` calls | 20/20 replies carried only their own name |

### Checked again against the live Worker

After `npm run deploy`, the same four calls were repeated against
`https://learn-mcp-step-01.stockroom-nimra.workers.dev/mcp` over real HTTPS:

| Live call | HTTP | Result |
| --- | --- | --- |
| `tools/list` | 200 | `greet`, `get_time` |
| `greet` with `Ayesha` | 200 | `Hello, Ayesha! This reply came from learn-mcp-step-01 on Cloudflare Workers.` |
| `get_time` with `Asia/Karachi` | 200 | `Sunday, 29 November 2026 at 05:23:01 GMT+5 (Asia/Karachi)` |
| `get_time` with `Mars/Olympus` | 200 | `isError: true`, `Unknown timezone "Mars/Olympus"` |

So the server works end to end on Cloudflare even though the local runtime will not start on this
machine.

### Deploy notes from this run

- The first `npm run deploy` asked for a `workers.dev` subdomain. It must be 3–63 characters of
  lowercase letters, numbers and hyphens, and unique across all of Cloudflare — pressing Enter or
  typing a single letter is rejected as invalid/unavailable.
- Just after a new subdomain is created, HTTPS can fail for a minute or two while DNS records
  update (`ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE`). Waiting and retrying is enough; nothing is
  wrong with the Worker.
- `curl` on this machine's Windows build failed the TLS handshake to `*.workers.dev`
  (`schannel: SEC_E_ILLEGAL_MESSAGE`) while Node's `fetch` and `openssl s_client` both succeeded,
  so the live checks were made with Node.

`npx tsc` passes with no errors. The Vitest file is the same test in the shape the step asks
for, ready to run once workerd starts on some machine.

## Why the factory, not one `McpServer` at module level

`createMcpHandler(createServer)` builds a fresh `McpServer` for **every request**. If instead a
single `McpServer` were constructed once at module level, every concurrent request in a Worker
isolate would share it: their tool handlers, notifications and any per-request state would
collide, so one caller's arguments could be seen by another request. The 20-call test exists to
catch exactly that — with a shared server, names leak between replies.

## Connecting a client

1. Deploy, then copy the `https://learn-mcp-step-01.<subdomain>.workers.dev/mcp` URL.
2. **claude.ai / Claude Desktop:** Settings → **Connectors** → **Add custom connector** → paste
   the URL. (The free plan allows one custom connector.)
3. **ChatGPT:** Settings → **Connectors / Plugins** → add a custom MCP server with the same URL.
   Its availability depends on the plan and region (Business/Enterprise/Edu workspaces always
   have it; some personal plans only list connectors read-only).
4. Test prompt in each: *"Use the greet tool to greet Ayesha."* Then *"What time is it in
   Asia/Karachi?"* — the second shows the model choosing between two tools.
5. Save the screenshots in this folder as `claude.png` and `chatgpt.png`, cropped of anything
   private.

## Client test results

### claude.ai — working ✅

![Claude calling greet and get_time on the live Worker](claude.png)

The connector was added as **`stockroom-nimra-step01`**, pointing at
`https://learn-mcp-step-01.stockroom-nimra.workers.dev/mcp`. One prompt asked for both tools:

> *"Use the greet tool to greet Ayesha", and "What time is it in Asia/Karachi?"*

Claude called both and answered:

- **greet:** `Hello, Ayesha! This reply came from learn-mcp-step-01 on Cloudflare Workers.`
- **get_time (Asia/Karachi):** `Sunday, 29 November 2026 at 05:31:08 GMT+5`

That is the whole step done end to end — a remote MCP server on Cloudflare, reached from a real
client over HTTPS, with the model choosing between two tools.

### ChatGPT — working ✅

![ChatGPT calling greet and get_time on the same Worker](chatgpt.png)

The same URL was added in ChatGPT as the connector **`stockroom-step01`** (Settings →
**Connectors / Plugins**). The same prompt was used in a chat called *"Greet Ayesha Timezone
Check"*:

> *"Use the greet tool to greet Ayesha", and "What time is it in Asia/Karachi?"*

ChatGPT called both tools and rendered them its own way — a greeting card, then a time card
showing `05:37:46 AM`, `Sunday, 29 November 2026`, `Pakistan Standard Time (PKT · UTC+5)` — and
closed with *"Both tools worked successfully!"*.

So **one server, two clients, same standard MCP**: the Worker uses only Streamable HTTP at
`/mcp` with no Claude-only or ChatGPT-only behaviour, which is what makes both work. (Custom
connectors in ChatGPT are not available on every plan or region; this account had it.)

## Reflection

- **What I learned:** I learned how to deploy a remote MCP server on Cloudflare Workers and connect the same URL to both Claude and ChatGPT. I also understood why the server creates a new `McpServer` for every request, so one user's data does not mix with another's.
- **What was hard, and how I got past it:** `npm run dev` and `npm test` crashed on my Windows machine because of a `workerd` bug. I got past it by bundling the code with esbuild, testing it in plain Node, and then checking the live Worker after deploying.
- **What I will learn next on my own:** I will learn to run the project on WSL2, so I can test Workers locally before deploying.
