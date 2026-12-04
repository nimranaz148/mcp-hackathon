/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import {
  assertDimensions,
  cosine,
  DocumentError,
  EMBEDDING_DIMENSIONS,
  evaluateRetrieval,
  MAX_DOCUMENT_CHARS,
  splitIntoPassages,
  testEmbed,
  THRESHOLDS,
  toVectorLiteral,
  type EvalPassage,
  type EvalQuestion,
} from "../src/retrieval";

/**
 * Retrieval, without a network or a database: the splitter, the vector helpers
 * and the question set from evals/retrieval.json, run with the test embedder.
 * CI fails if found-in-top-three or correct abstentions drop below the minimums
 * in that file. (`npm run eval:retrieval -- --real` is the measured run.)
 */

const policyFiles = import.meta.glob("../data/policies/*/*.md", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;
const evalSet = (
  import.meta.glob("../evals/retrieval.json", { import: "default", eager: true }) as Record<
    string,
    { minimums: { foundInTopThree: number; correctAbstentions: number }; questions: EvalQuestion[] }
  >
)["../evals/retrieval.json"];

describe("splitIntoPassages", () => {
  it("makes one passage per numbered rule, with its line number", () => {
    const { title, passages } = splitIntoPassages("# Returns\nIntro line.\n1. First rule.\n2) Second rule.\n");
    expect(title).toBe("Returns");
    expect(passages).toEqual([
      { line: 3, content: "First rule." },
      { line: 4, content: "Second rule." },
    ]);
  });

  it("joins a rule that continues on the next line", () => {
    const { passages } = splitIntoPassages("1. A long rule\nthat continues here.\n2. Another.");
    expect(passages[0].content).toBe("A long rule that continues here.");
    expect(passages).toHaveLength(2);
  });

  it("refuses a document with no rules, or one that is too large", () => {
    expect(() => splitIntoPassages("Just a paragraph.")).toThrow(DocumentError);
    expect(() => splitIntoPassages("1. x\n".repeat(MAX_DOCUMENT_CHARS))).toThrow(DocumentError);
  });
});

describe("vectors", () => {
  it("test embeddings have the dimensions the column expects", () => {
    expect(testEmbed("discount policy")).toHaveLength(EMBEDDING_DIMENSIONS);
  });

  it("fails loudly on a vector of the wrong length (a different model)", () => {
    expect(() => assertDimensions([[1, 2, 3]])).toThrow(/1024/);
  });

  it("scores the same text 1 and unrelated text near 0", () => {
    const a = testEmbed("customers may return unopened goods");
    expect(cosine(a, a)).toBeCloseTo(1);
    expect(cosine(a, testEmbed("airline travel booking"))).toBeLessThan(0.1);
  });

  it("writes a vector in pgvector's text form", () => {
    expect(toVectorLiteral([0.5, -1, 2])).toBe("[0.5,-1,2]");
  });
});

describe("the retrieval question set", () => {
  // Embed each company's policy pack once.
  const passagesByCompany: Record<string, EvalPassage[]> = {};
  for (const [path, markdown] of Object.entries(policyFiles)) {
    const [, company, document] = /pack-([ab])\/([\w-]+)\.md$/.exec(path)!;
    const { passages } = splitIntoPassages(markdown);
    (passagesByCompany[company] ??= []).push(
      ...passages.map((p) => ({ document, line: p.line, content: p.content, embedding: testEmbed(p.content) })),
    );
  }

  const report = evaluateRetrieval(evalSet.questions, passagesByCompany, testEmbed, THRESHOLDS.test);

  it("has twelve questions, six per company, each company with one off-topic question", () => {
    expect(evalSet.questions).toHaveLength(12);
    for (const company of ["a", "b"]) {
      const mine = evalSet.questions.filter((q) => q.company === company);
      expect(mine).toHaveLength(6);
      expect(mine.filter((q) => q.expect === "abstain")).toHaveLength(1);
    }
  });

  it("finds the right rule in the top three", () => {
    expect(report.failures).toEqual([]);
    expect(report.foundInTopThree / report.answerable).toBeGreaterThanOrEqual(evalSet.minimums.foundInTopThree);
  });

  it("abstains where the policies do not cover the question", () => {
    expect(report.correctAbstentions / report.abstainable).toBeGreaterThanOrEqual(evalSet.minimums.correctAbstentions);
  });

  it("gives each company its own rule for the same question", () => {
    const sameQuestion = evalSet.questions.filter((q) => q.question.startsWith("How much discount can a salesperson give"));
    expect(sameQuestion.map((q) => q.company).sort()).toEqual(["a", "b"]);
    // Company A's limit is 10%, company B's is 5%.
    expect(passagesByCompany.a.find((p) => p.document === "discounts" && p.line === 2)?.content).toContain("10%");
    expect(passagesByCompany.b.find((p) => p.document === "discounts" && p.line === 2)?.content).toContain("5%");
  });
});
