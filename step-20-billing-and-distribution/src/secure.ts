import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { forTenant } from "./db";
import { rateLimited } from "./rate-limit";
import { forbiddenScope, markUntrusted, requiredScope, scopeAllowed } from "./security-policy";
import { meter } from "./billing";
import { errorType, log } from "./trace";
import type { Tenant } from "./tenant";

/**
 * One place that every tool call passes through.
 *
 * It wraps `server.registerTool`, so each tool registered AFTER this call gets, with
 * no change to the tool itself:
 *   1. a scope check (a token limited to read cannot call a writing tool),
 *   2. a per-user rate limit for read-only tools (writing tools count themselves),
 *   3. an audit row: who, which tool, when, how it ended, how long. Never arguments
 *      or results,
 *   4. a note on every successful result that its text is data, not instructions.
 * Because it is central, a tool added later cannot forget any of these.
 */

type Outcome = "ok" | "error" | "denied";

/** Tools that must keep working when the plan limit is reached, so the user can see why and upgrade. */
const UNMETERED = new Set(["get_my_plan", "upgrade_plan"]);

/** Directory review wants `annotations.title` on every tool; copy the tool's title there. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const withTitle = (config: any) => (config?.title ? { ...config, annotations: { ...config.annotations, title: config.annotations?.title ?? config.title } } : config);

async function audit(tenant: Tenant, tool: string, outcome: Outcome, startedAt: number, error?: unknown): Promise<void> {
  const ms = Math.max(0, Date.now() - startedAt);
  // A structured log line (Workers Logs) and a database row. The log never holds
  // arguments or results either.
  log(outcome === "ok" ? "info" : outcome === "error" ? "error" : "warn", "tool_call", {
    org: tenant.orgId,
    user: tenant.userId,
    tool,
    outcome,
    ms,
    ...(error === undefined ? {} : { errorType: errorType(error) }),
  });
  try {
    await forTenant(env, tenant, (tx) => [
      tx.query("insert into sales.audit_log (org_id, user_id, tool, outcome, duration_ms) values ($1, $2, $3, $4, $5)", [
        tenant.orgId,
        tenant.userId,
        tool,
        outcome,
        ms,
      ]),
    ]);
  } catch (error) {
    // Auditing must not take a tool down, but a failure must be visible.
    console.error("audit: could not write the audit row", { tool, error: String(error) });
  }
}

export function secureTools(server: McpServer, tenant: Tenant, tokenScopes: readonly string[]): void {
  // The SDK's registerTool is heavily generic; the wrapper only needs the name, the
  // config's annotations and the callback, so it is typed loosely on purpose.
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const original = server.registerTool.bind(server) as (...args: any[]) => unknown;

  (server as any).registerTool = (name: string, config: any, callback: (...args: any[]) => Promise<any>) =>
    original(name, withTitle(config), async (...args: any[]) => {
      const startedAt = Date.now();
      const readOnly = config?.annotations?.readOnlyHint === true;

      const required = requiredScope(name, readOnly);
      if (!scopeAllowed(tokenScopes, required)) {
        await audit(tenant, name, "denied", startedAt);
        return forbiddenScope(required);
      }

      if (readOnly) {
        const limited = await rateLimited(tenant, "read");
        if (limited) {
          await audit(tenant, name, "denied", startedAt);
          return limited;
        }
      }

      // The plan check, on EVERY call: the server decides, never the model or a widget.
      if (!UNMETERED.has(name)) {
        const blocked = await meter(tenant, 1);
        if (blocked) {
          await audit(tenant, name, "denied", startedAt);
          return blocked;
        }
      }

      try {
        const result = await callback(...args);
        await audit(tenant, name, result?.isError ? "error" : "ok", startedAt);
        return result && typeof result === "object" && "content" in result ? markUntrusted(result) : result;
      } catch (error) {
        await audit(tenant, name, "error", startedAt, error);
        throw error;
      }
    });
  /* eslint-enable @typescript-eslint/no-explicit-any */
}