import { span } from "./trace";
import { assertDimensions, testEmbed, THRESHOLDS, type EmbedderKind } from "./retrieval";

/**
 * Turns text into vectors inside the Worker.
 *
 * Production uses bge-m3 on Workers AI through the `AI` binding. Setting the
 * variable `EMBEDDER=test` swaps in the deterministic test embedder, so local runs
 * and CI need no network and no account. Questions and passages MUST be embedded
 * by the same model: vectors from different models cannot be compared.
 */

const MODEL = "@cf/baai/bge-m3";

/** Which embedder this Worker uses. */
export function embedderKind(env: Env): EmbedderKind {
  return env.EMBEDDER === "test" ? "test" : "real";
}

/** The abstain threshold for the embedder in use (see THRESHOLDS in retrieval.ts). */
export function thresholdFor(env: Env): number {
  return THRESHOLDS[embedderKind(env)];
}

/** Embeds a batch of texts, and fails loudly unless every vector has 1,024 numbers. */
export async function embed(env: Env, texts: string[]): Promise<number[][]> {
  if (embedderKind(env) === "test") return assertDimensions(texts.map(testEmbed));

  // The model name is a plain string so this compiles whichever model list the
  // generated Workers types ship with.
  const ai = env.AI as unknown as { run(model: string, input: { text: string[] }): Promise<{ data?: number[][] }> };
  const result = await span("ai.embed", {}, () => ai.run(MODEL, { text: texts }));
  if (!result.data) throw new Error("Workers AI returned no embeddings.");
  return assertDimensions(result.data);
}
