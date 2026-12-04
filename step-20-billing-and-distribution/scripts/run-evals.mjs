import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resultsTable, scoreEval } from "../evals/score.mjs";
import { devVars } from "./embedder.mjs";

/**
 * Runs the 30 prompts in evals/prompts.json against your STAGING server through the
 * Claude API's MCP connector, checks which tool the model called first, and writes a
 * results table to evals/results.md.
 *
 *   npm run evals                 # all 30
 *   npm run evals -- e03 e07      # only these
 *
 * Needs, in .dev.vars or the environment:
 *   ANTHROPIC_API_KEY   your Claude API key (a run costs a little)
 *   STAGING_MCP_URL     https://learn-mcp-step-17.<you>.workers.dev/mcp  (staging, never production)
 *   STAGING_MCP_TOKEN   an access token for a TEST user of a test company
 *
 * Writing prompts (create_order, remove_member...) really run, so point this ONLY at a
 * staging Neon branch. The MCP connector's request shape changes between beta
 * versions: check docs.claude.com (MCP connector) if the API answers 400.
 */

const stepRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vars = { ...(await devVars(stepRoot)), ...process.env };
for (const name of ["ANTHROPIC_API_KEY", "STAGING_MCP_URL", "STAGING_MCP_TOKEN"]) {
  if (!vars[name]) {
    console.error(`${name} is not set. Add it to .dev.vars (see .dev.vars.example).`);
    process.exit(1);
  }
}

const MODEL = vars.EVAL_MODEL ?? "claude-sonnet-5-5";
// --file evals/dashboard-prompts.json runs the dashboard set instead of the main one.
const fileFlag = process.argv.indexOf("--file");
const promptFile = fileFlag === -1 ? path.join("evals", "prompts.json") : process.argv[fileFlag + 1];
const { prompts } = JSON.parse(await readFile(path.join(stepRoot, promptFile), "utf8"));
const only = process.argv.slice(2).filter((a) => /^e\d+$/.test(a));
// --min 0.9 : the lowest pass rate that still counts as success (default 1: every prompt).
const minFlag = process.argv.indexOf("--min");
const minRate = minFlag === -1 ? 1 : Number(process.argv[minFlag + 1]);
const chosen = only.length ? prompts.filter((p) => only.includes(p.id)) : prompts;

async function ask(prompt) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": vars.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "mcp-client-2025-11-20",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1024,
      messages: [{ role: "user", content: prompt }],
      mcp_servers: [{ type: "url", url: vars.STAGING_MCP_URL, name: "stockroom", authorization_token: vars.STAGING_MCP_TOKEN }],
      tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom" }],
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`Claude API ${response.status}: ${JSON.stringify(body.error ?? body).slice(0, 300)}`);
  return body.content.filter((block) => block.type === "mcp_tool_use").map((block) => ({ name: block.name, input: block.input }));
}

const rows = [];
for (const entry of chosen) {
  try {
    const calls = await ask(entry.prompt);
    rows.push({ ...entry, ...scoreEval(entry, calls) });
  } catch (error) {
    rows.push({ ...entry, pass: false, reason: String(error.message).slice(0, 120) });
  }
  const last = rows[rows.length - 1];
  console.log(`${last.pass ? "pass" : "FAIL"}  ${entry.id}  ${entry.expectTool}${last.pass ? "" : "  <- " + last.reason}`);
}

const table = resultsTable(`Claude API (${MODEL}), ${new Date().toISOString().slice(0, 10)}`, rows);
await writeFile(path.join(stepRoot, "evals", fileFlag === -1 ? "results.md" : "dashboard-results.md"), `# Eval results\n\n${table}\n`, "utf8");
console.log(`\n${rows.filter((r) => r.pass).length}/${rows.length} passed. Table written to evals/results.md`);
const rate = rows.filter((r) => r.pass).length / rows.length;
console.log(`Pass rate ${(rate * 100).toFixed(0)}% (minimum ${(minRate * 100).toFixed(0)}%).`);
process.exit(rate >= minRate ? 0 : 1);