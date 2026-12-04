import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
// `cloudflare:workers` hands a tool this request's bindings. It is request-scoped, so the
// Worker keeps nothing of its own between calls.
import { env } from "cloudflare:workers";
import { registerAuditTools } from "./audit-tools";
import { createAuth, type Auth } from "./auth";
import { registerCompanyTools } from "./company-tools";
import { requestStateVerifier } from "./confirm";
import { registerInventoryTools } from "./inventory-tools";
import { handleConsent, handleSignIn, renderConsentPage, renderSignInPage } from "./pages";
import { registerPlaybookTools } from "./playbook-tools";
import { registerPurchaseTools } from "./purchase-tools";
import { secureTools } from "./secure";
import { registerSkills } from "./skills";
import { resolveTenant, type Tenant } from "./tenant";
import { registerWidgets } from "./widgets";

// The Durable Object class must be exported from the entry file (see wrangler.jsonc).
export { UserState } from "./user-state";
/**
 * What `createMcpHandler` passes the factory on every request. The wrapper below
 * puts the resolved tenant in `authInfo.extra`, so the tools never touch the raw
 * token and never take a company id from their arguments.
 */
type RequestContext = {
  authInfo?: { scopes?: string[]; extra?: Record<string, unknown> };
};

/**
 * Builds one MCP server for one request, for one signed-in caller.
 *
 * `createMcpHandler` calls this factory on every request, so no caller's data
 * lives in module scope. Business data is in Neon Postgres and auth data in D1,
 * for the same reason: the next call may reach a different copy of this Worker.
 *
 * Every name, description and schema below is read by the model, not a person.
 * They are the interface: the model picks a tool from its description alone.
 */
function createServer(ctx: RequestContext) {
  const tenant = ctx.authInfo?.extra?.tenant as Tenant | undefined;

  // The /mcp wrapper refuses a request without a tenant, so this can only mean
  // a wiring mistake. Failing loudly beats serving tools with no company.
  if (tenant === undefined) {
    throw new Error("No tenant was resolved for this request.");
  }

  const server = new McpServer(
    {
      name: "learn-mcp-step-21",
      version: "1.0.0",
    },
    {
      // A confirmation's `requestState` comes back from the client, so it is verified
      // (HMAC, bound to this company and user, with an expiry) before any tool sees it.
      requestState: { verify: requestStateVerifier(tenant) },
    },
  );

  // Step 16: every tool registered below passes through scope checks, a read rate
  // limit, the audit log and the untrusted-data note (src/secure.ts).
  secureTools(server, tenant, ctx.authInfo?.scopes ?? []);

  // CORE: sign-in and people, products and stock, purchase orders, screens, audit.
  registerCompanyTools(server, tenant);
  registerInventoryTools(server, tenant);
  registerPurchaseTools(server, tenant);
  registerWidgets(server, tenant);
  registerAuditTools(server, tenant);
  // EXTRA 2 (Skills over MCP): the shared weekly-reorder-review skill and the company's own
  // playbook (reorder rules, supplier terms, approvers), plus the manager-only tool that edits it.
  // (EXTRA 1, the purchase-order draft in a Durable Object, is registered with the purchase tools.)
  registerSkills(server, tenant);
  registerPlaybookTools(server, tenant);
  return server;
}

// The handler is created once when the Worker starts; only the MCP server inside
// it is per request.
const handler = createMcpHandler(createServer, { route: "/mcp" });

/** The public URL of this Worker, without a trailing slash. */
function publicUrl(env: Env): string {
  return env.BETTER_AUTH_URL.replace(/\/+$/, "");
}

/**
 * The protected `/mcp` endpoint.
 *
 * `requireMcpAuth` verifies the bearer token's signature, issuer, audience and
 * expiry against the auth server's JWKS, and answers an unauthenticated request
 * with the 401 + `WWW-Authenticate` challenge that makes a client start the
 * OAuth flow. Only then is the tenant resolved and the MCP handler called, with
 * the tenant carried inside `authInfo` rather than in module state.
 */
function mcpEndpoint(request: Request, env: Env, auth: Auth): Promise<Response> {
  const guard = requireMcpAuth(
    auth,
    async (verifiedRequest, claims) => {
      const tenant = await resolveTenant(env, claims);

      if (tenant === null) {
        // The token is valid but its user is no longer a member of that company
        // (removed or demoted since the token was issued). A fresh token would
        // not help: the membership is the authority, so the request stops here.
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32001,
              message:
                "Your access token is valid, but your membership of this company is no longer active. Ask a company admin to restore it, then reconnect the server.",
            },
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }

      const authorization = verifiedRequest.headers.get("authorization") ?? "";
      return handler.fetch(verifiedRequest, {
        authInfo: {
          token: authorization.replace(/^Bearer\s+/i, ""),
          clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
          scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
          expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
          extra: { tenant },
        },
      });
    },
    // The audience must match the resource the mcp() plugin issued tokens for.
    { resource: `${publicUrl(env)}/mcp` },
  );

  return guard(request);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Everything Better Auth serves: /api/auth/* (sign-up, sign-in, OAuth) and
    // the /.well-known/* discovery documents MCP clients look for.
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return createAuth(env).handler(request);
    }

    if (url.pathname === "/mcp") {
      return mcpEndpoint(request, env, createAuth(env));
    }

    // The two small pages the OAuth flow needs. They are ours, so the sign-in
    // and consent screens look like this product rather than a third party.
    if (url.pathname === "/sign-in") {
      return request.method === "POST"
        ? handleSignIn(request, createAuth(env))
        : renderSignInPage(request);
    }

    if (url.pathname === "/consent") {
      return request.method === "POST"
        ? handleConsent(request, createAuth(env))
        : renderConsentPage(request, createAuth(env));
    }

    // A person opening the deployed URL gets a short human explanation instead
    // of a 404, because the Worker has no other front page yet.
    if (url.pathname === "/") {
      return new Response(
        `Stockroom sales MCP server\n\nThe connector URL is ${publicUrl(env)}/mcp. Add it in Claude or ChatGPT and sign in when asked. Business data lives in Neon Postgres; sign-in data lives in D1.\n`,
        { headers: { "content-type": "text/plain; charset=utf-8" } },
      );
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

