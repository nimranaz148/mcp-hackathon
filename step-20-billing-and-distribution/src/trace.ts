/**
 * Structured logs and timing spans.
 *
 * Every line is one JSON object, so Workers Logs can search and count it
 * (`outcome = "error"`, `tool = "list_orders"`, p95 of `ms`). Nothing here accepts
 * arguments or results, so a secret or a customer's details cannot be logged by
 * accident: only the fields named below exist.
 *
 * Cloudflare's own traces (enabled in wrangler.jsonc) already cover each request,
 * subrequest and Durable Object or queue call. `span()` adds named timings around the
 * calls this server cares about (database, queue, workflow, embeddings) as log lines
 * with a shared `requestId`, so one tool call can be followed end to end.
 */

export type LogLevel = "info" | "warn" | "error";

/** Names a span may have. A fixed list keeps the logs countable. */
export type SpanName = "db.transaction" | "queue.send" | "workflow.create" | "ai.embed" | "webhook.deliver";

/** What may appear on a log line: ids and short labels, never free text from users. */
export type LogFields = {
  org?: string;
  user?: string;
  tool?: string;
  requestId?: string;
  outcome?: "ok" | "error" | "denied";
  errorType?: string;
  ms?: number;
  span?: SpanName;
};

export function log(level: LogLevel, event: string, fields: LogFields = {}): void {
  const line = JSON.stringify({ level, event, at: new Date().toISOString(), ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

/** The name of an error, for `errorType`. Never its message: messages can carry data. */
export function errorType(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

/** Times `fn` and logs one span line, whether it succeeds or throws. */
export async function span<T>(name: SpanName, fields: LogFields, fn: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    const result = await fn();
    log("info", "span", { ...fields, span: name, outcome: "ok", ms: Date.now() - started });
    return result;
  } catch (error) {
    log("error", "span", { ...fields, span: name, outcome: "error", errorType: errorType(error), ms: Date.now() - started });
    throw error;
  }
}