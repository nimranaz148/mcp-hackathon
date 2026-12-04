import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { assertDimensions, splitIntoPassages, testEmbed } from "../src/retrieval.ts";

/**
 * Embedding for the scripts that run on your machine.
 *
 * Default is the deterministic test embedder, which needs no network and no
 * account. `--real` calls bge-m3 on Workers AI through Cloudflare's REST API, so
 * it needs CF_ACCOUNT_ID and CF_API_TOKEN (an API token with Workers AI access) in
 * the environment or `.dev.vars`. The Worker itself uses the `AI` binding instead.
 */

export const MODEL = "@cf/baai/bge-m3";

/** Reads KEY=value lines from .dev.vars, for the real embedder's credentials. */
export async function devVars(stepRoot) {
  const values = {};
  try {
    for (const line of (await readFile(path.join(stepRoot, ".dev.vars"), "utf8")).split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (match) values[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
    }
  } catch {
    // No .dev.vars: the process environment is used.
  }
  return values;
}

/** Returns embed(texts) -> number[][] and the kind it used. */
export async function makeEmbedder(stepRoot, real) {
  if (!real) {
    return { kind: "test", embed: async (texts) => assertDimensions(texts.map(testEmbed)) };
  }

  const vars = { ...(await devVars(stepRoot)), ...process.env };
  const account = vars.CF_ACCOUNT_ID;
  const token = vars.CF_API_TOKEN;
  if (!account || !token) {
    throw new Error("--real needs CF_ACCOUNT_ID and CF_API_TOKEN (see .dev.vars.example).");
  }

  return {
    kind: "real",
    embed: async (texts) => {
      const out = [];
      // The API takes a batch; 50 at a time keeps each request small.
      for (let i = 0; i < texts.length; i += 50) {
        const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ text: texts.slice(i, i + 50) }),
        });
        const body = await response.json();
        if (!response.ok || !body.success) {
          throw new Error(`Workers AI said: ${JSON.stringify(body.errors ?? body)}`);
        }
        out.push(...body.result.data);
      }
      return assertDimensions(out);
    },
  };
}

/** Reads one pack of policy files: [{ document: "discounts", title, passages }]. */
export async function readPack(stepRoot, pack) {
  const dir = path.join(stepRoot, "data", "policies", `pack-${pack}`);
  const files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
  const documents = [];
  for (const file of files) {
    const { title, passages } = splitIntoPassages(await readFile(path.join(dir, file), "utf8"));
    documents.push({ document: file.replace(/\.md$/, ""), title: title ?? file, passages });
  }
  return documents;
}
