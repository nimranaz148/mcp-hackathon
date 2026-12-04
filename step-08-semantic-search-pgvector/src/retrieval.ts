/**
 * Search by meaning, without any Cloudflare or database code.
 *
 * Everything here is plain TypeScript with no imports, so the Worker, the
 * `npm run embed` and `npm run eval:retrieval` scripts (run by Node), and the unit
 * tests all use the exact same splitting, scoring and abstaining rules.
 */

/** bge-m3 returns vectors of this length. The `vector(1024)` columns must match. */
export const EMBEDDING_DIMENSIONS = 1024;

/**
 * The lowest cosine similarity a search accepts. Below it the tool abstains
 * instead of offering the closest wrong passage. The real value comes from running
 * `npm run eval:retrieval -- --real` and picking the level that keeps every
 * answerable question above it and every off-topic question below it.
 */
export const THRESHOLDS = {
  /** bge-m3 on Workers AI. */
  real: 0.5,
  /** The deterministic test embedder below: word overlap scores lower than meaning. */
  test: 0.22,
} as const;

export type EmbedderKind = keyof typeof THRESHOLDS;

// ---------------------------------------------------------------------------
// The deterministic test embedder
// ---------------------------------------------------------------------------

const STOPWORDS = new Set(
  "a an the of to in on at for from by with and or is are was were be been can could may might should would will shall do does did how what which who whom when where why we you they it its our your their this that these those any no not than then there into as if per has have had i me my us".split(
    " ",
  ),
);

/** Very small stemmer: enough that "returns" and "return" land on the same word. */
function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 4 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * A deterministic stand-in for an embeddings model: each meaningful word is hashed
 * into one of 1,024 slots, and the vector is normalised. Two texts score high when
 * they share words, which is enough for unit tests and CI to run with no network.
 * It is NOT a measure of how the real model behaves; the measured run uses bge-m3.
 */
export function testEmbed(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const raw of words) {
    if (STOPWORDS.has(raw)) continue;
    const word = stem(raw);
    const hash = fnv1a(word);
    vector[hash % EMBEDDING_DIMENSIONS] += (hash >>> 16) & 1 ? 1 : -1;
  }
  return normalise(vector);
}

function normalise(vector: number[]): number[] {
  const length = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  return length === 0 ? vector : vector.map((x) => x / length);
}

// ---------------------------------------------------------------------------
// Vectors
// ---------------------------------------------------------------------------

/** Cosine similarity of two vectors, 1 meaning the same direction (pgvector: 1 - (a <=> b)). */
export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return normA === 0 || normB === 0 ? 0 : dot / Math.sqrt(normA * normB);
}

/** Fails loudly unless every vector has the dimensions the column expects. */
export function assertDimensions(vectors: number[][]): number[][] {
  for (const [index, vector] of vectors.entries()) {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Embedding ${index} has ${Array.isArray(vector) ? vector.length : "no"} dimensions; the column is vector(${EMBEDDING_DIMENSIONS}). Questions and passages must use the same model.`,
      );
    }
  }
  return vectors;
}

/** pgvector's text form of a vector, for `$n::vector`. */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

// ---------------------------------------------------------------------------
// Passages
// ---------------------------------------------------------------------------

export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_PASSAGES = 100;

/** A document the splitter cannot use. The message says what to change. */
export class DocumentError extends Error {}

export type SplitPassage = {
  /** The line of the document the rule starts on, 1-based, so a person can find it. */
  line: number;
  content: string;
};

/**
 * Splits a document into one passage per numbered rule ("1. ...", "2) ...").
 *
 * A rule may continue on the lines after it. Lines before the first rule (the
 * title, an intro) are not passages; a `# Title` line becomes the document title.
 */
export function splitIntoPassages(markdown: string): { title: string | null; passages: SplitPassage[] } {
  if (markdown.length > MAX_DOCUMENT_CHARS) {
    throw new DocumentError(
      `This document is ${markdown.length} characters; the limit is ${MAX_DOCUMENT_CHARS}. Split it into smaller documents.`,
    );
  }

  const lines = markdown.split(/\r?\n/);
  let title: string | null = null;
  const passages: SplitPassage[] = [];

  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    const heading = /^#\s+(.+)$/.exec(line);
    if (heading && title === null) {
      title = heading[1].trim();
      continue;
    }
    const rule = /^\d+[.)]\s+(.+)$/.exec(line);
    if (rule) {
      passages.push({ line: index + 1, content: rule[1].trim() });
    } else if (line.length > 0 && passages.length > 0 && !heading) {
      passages[passages.length - 1].content += ` ${line}`;
    }
  }

  if (passages.length === 0) {
    throw new DocumentError('No numbered rules found. Write each rule on its own line, starting "1. ", "2. " and so on.');
  }
  if (passages.length > MAX_PASSAGES) {
    throw new DocumentError(`This document has ${passages.length} rules; the limit is ${MAX_PASSAGES}.`);
  }
  return { title, passages };
}

// ---------------------------------------------------------------------------
// Measuring retrieval
// ---------------------------------------------------------------------------

export type EvalPassage = { document: string; line: number; content: string; embedding: number[] };

export type EvalQuestion = {
  id: string;
  company: string;
  question: string;
  /** The document and line that should come back in the top three, or "abstain". */
  expect: { document: string; line: number } | "abstain";
};

export type EvalReport = {
  answerable: number;
  foundInTopThree: number;
  abstainable: number;
  correctAbstentions: number;
  failures: string[];
};

/**
 * Runs a question set the way the search tool does: rank this company's passages
 * by cosine similarity, keep the top three, and abstain below the threshold.
 */
export function evaluateRetrieval(
  questions: EvalQuestion[],
  passagesByCompany: Record<string, EvalPassage[]>,
  embedQuestion: (text: string) => number[],
  threshold: number,
): EvalReport {
  const report: EvalReport = { answerable: 0, foundInTopThree: 0, abstainable: 0, correctAbstentions: 0, failures: [] };

  for (const q of questions) {
    const vector = embedQuestion(q.question);
    const ranked = (passagesByCompany[q.company] ?? [])
      .map((p) => ({ ...p, similarity: cosine(vector, p.embedding) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3);
    const abstained = ranked.length === 0 || ranked[0].similarity < threshold;

    if (q.expect === "abstain") {
      report.abstainable += 1;
      if (abstained) report.correctAbstentions += 1;
      else report.failures.push(`${q.id}: should abstain but returned ${ranked[0].document}:${ranked[0].line} (${ranked[0].similarity.toFixed(2)})`);
    } else {
      report.answerable += 1;
      const expected = q.expect;
      const hit = !abstained && ranked.some((p) => p.document === expected.document && p.line === expected.line);
      if (hit) report.foundInTopThree += 1;
      else
        report.failures.push(
          `${q.id}: expected ${expected.document}:${expected.line}, got ${abstained ? "an abstention" : ranked.map((p) => `${p.document}:${p.line} (${p.similarity.toFixed(2)})`).join(", ")}`,
        );
    }
  }
  return report;
}
