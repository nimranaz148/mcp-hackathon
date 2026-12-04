/**
 * A smoke test for a deployed server, with no credentials:
 *
 *   npm run smoke -- https://learn-mcp-step-18-staging.<you>.workers.dev
 *
 * It checks what a signed-out caller sees: the front page names the connector URL,
 * /mcp answers 401 with the OAuth discovery challenge, the discovery document names the
 * same server, and an unknown path is 404. If any of this fails after a release, roll back.
 */

const base = (process.argv[2] ?? "").replace(/\/+$/, "");
if (!/^https:\/\//.test(base)) {
  console.error("Usage: npm run smoke -- https://<your-worker-url>");
  process.exit(1);
}

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `  ${detail}`}`);
  if (!ok) failed += 1;
};

const front = await fetch(`${base}/`);
check("front page explains the connector URL", front.status === 200 && (await front.text()).includes("/mcp"), `status ${front.status}`);

const mcp = await fetch(`${base}/mcp`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
});
check("/mcp without a token is 401", mcp.status === 401, `status ${mcp.status}`);
check("401 carries the OAuth discovery challenge", (mcp.headers.get("www-authenticate") ?? "").includes("resource_metadata"));

const meta = await fetch(`${base}/.well-known/oauth-protected-resource`);
const body = meta.ok ? await meta.json() : {};
check("protected-resource metadata names this server", typeof body.resource === "string" && body.resource.startsWith(base), `got ${JSON.stringify(body).slice(0, 120)}`);

check("an unknown path is 404", (await fetch(`${base}/.env`)).status === 404);

process.exit(failed === 0 ? 0 : 1);