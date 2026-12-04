import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toVectorLiteral } from "../src/retrieval.ts";
import { connect } from "./load-env.mjs";
import { devVars, makeEmbedder, readPack } from "./embedder.mjs";

/**
 * Loads a company's sales policies and product descriptions, with embeddings.
 *
 *   npm run embed -- --org <orgId> --pack a              # test embedder, no network
 *   npm run embed -- --org <orgId> --pack b --real      # bge-m3 on Workers AI
 *   npm run embed -- --org <orgId> --pack a --db TENANT_DATABASE_URL_ACME
 *
 * `--pack a|b` picks data/policies/pack-a or pack-b (two companies with different
 * rules: pack b has the lower discount limit). `--db` names the variable that holds
 * a dedicated company's database URL; without it the shared NEON_DATABASE_URL is
 * used. Use the OWNER role's URL. Re-running replaces what was loaded before.
 *
 * Questions and passages must be embedded by the same model: load with --real if
 * the Worker uses bge-m3 (the default), or with the test embedder only when the
 * Worker runs with EMBEDDER=test.
 */

const stepRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const orgId = arg("org");
const pack = arg("pack");
const real = process.argv.includes("--real");
const dbVar = arg("db") ?? "NEON_DATABASE_URL";

if (!orgId || !["a", "b"].includes(pack ?? "")) {
  console.error("Usage: npm run embed -- --org <orgId> --pack a|b [--real] [--db <URL_VARIABLE>]");
  process.exit(1);
}

const vars = { ...(await devVars(stepRoot)), ...process.env };
if (!vars[dbVar]) {
  console.error(`${dbVar} is not set. Add it to .dev.vars (owner role connection string).`);
  process.exit(1);
}

const { kind, embed } = await makeEmbedder(stepRoot, real);
const documents = await readPack(stepRoot, pack);
const passages = documents.flatMap((d) => d.passages.map((p) => ({ document: d.document, ...p })));
const passageVectors = await embed(passages.map((p) => p.content));

const descriptions = JSON.parse(await readFile(path.join(stepRoot, "data", "product-descriptions.json"), "utf8"));
const productNames = Object.keys(descriptions);
const productVectors = await embed(productNames.map((name) => `${name}. ${descriptions[name]}`));

const { client, close } = await connect(vars[dbVar]);
try {
  await client.query("begin");
  // Row-level security is forced, so the company is set for this transaction.
  await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);

  await client.query("delete from sales.policy_passages where org_id = $1", [orgId]);
  await client.query("delete from sales.policy_documents where org_id = $1", [orgId]);

  for (const doc of documents) {
    await client.query("insert into sales.policy_documents (org_id, document_id, title) values ($1, $2, $3)", [
      orgId,
      doc.document,
      doc.title,
    ]);
  }
  for (const [i, p] of passages.entries()) {
    await client.query(
      "insert into sales.policy_passages (org_id, document_id, line, content, embedding) values ($1, $2, $3, $4, $5::vector)",
      [orgId, p.document, p.line, p.content, toVectorLiteral(passageVectors[i])],
    );
  }

  let described = 0;
  for (const [i, name] of productNames.entries()) {
    const result = await client.query(
      "update sales.products set description = $3, description_embedding = $4::vector where org_id = $1 and name = $2",
      [orgId, name, descriptions[name], toVectorLiteral(productVectors[i])],
    );
    described += result.rowCount ?? 0;
  }

  await client.query("commit");
  console.log(
    `Loaded ${documents.length} document(s), ${passages.length} passage(s) and ${described} product description(s) for ${orgId} (embedder: ${kind}).`,
  );
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  close();
}
