import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateRetrieval, THRESHOLDS } from "../src/retrieval.ts";
import { makeEmbedder, readPack } from "./embedder.mjs";

/**
 * Measures retrieval against evals/retrieval.json and fails when it gets worse.
 *
 *   npm run eval:retrieval            # test embedder, no network (what CI runs)
 *   npm run eval:retrieval -- --real  # bge-m3 on Workers AI (the measured run)
 *   npm run eval:retrieval -- --threshold 0.55   # try another abstain threshold
 *
 * It needs no database: it ranks each company's passages in memory with the same
 * cosine rule the SQL uses (1 - (a <=> b)).
 */

const stepRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const real = process.argv.includes("--real");
const flag = process.argv.indexOf("--threshold");
const { kind, embed } = await makeEmbedder(stepRoot, real);
const threshold = flag === -1 ? THRESHOLDS[kind] : Number(process.argv[flag + 1]);

const evalSet = JSON.parse(await readFile(path.join(stepRoot, "evals", "retrieval.json"), "utf8"));

// Embed each company's passages once.
const passagesByCompany = {};
for (const company of new Set(evalSet.questions.map((q) => q.company))) {
  const documents = await readPack(stepRoot, company);
  const flat = documents.flatMap((d) => d.passages.map((p) => ({ document: d.document, line: p.line, content: p.content })));
  const vectors = await embed(flat.map((p) => p.content));
  passagesByCompany[company] = flat.map((p, i) => ({ ...p, embedding: vectors[i] }));
}

// Embed the questions, then rank synchronously.
const questionVectors = new Map();
const vectors = await embed(evalSet.questions.map((q) => q.question));
evalSet.questions.forEach((q, i) => questionVectors.set(q.question, vectors[i]));

const report = evaluateRetrieval(evalSet.questions, passagesByCompany, (text) => questionVectors.get(text), threshold);

const found = report.foundInTopThree / report.answerable;
const abstained = report.correctAbstentions / report.abstainable;
console.log(`embedder: ${kind}   threshold: ${threshold}`);
console.log(`found in top three: ${report.foundInTopThree}/${report.answerable} (${(found * 100).toFixed(0)}%)`);
console.log(`correct abstentions: ${report.correctAbstentions}/${report.abstainable} (${(abstained * 100).toFixed(0)}%)`);
for (const failure of report.failures) console.log(`  FAIL ${failure}`);

const { minimums } = evalSet;
if (found < minimums.foundInTopThree || abstained < minimums.correctAbstentions) {
  console.error("\nRetrieval got worse than the minimums in evals/retrieval.json.");
  process.exit(1);
}
