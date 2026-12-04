import { acceptedContent, createRequestStateCodec, inputRequired, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { confirmationMatches, hashArguments, type ConfirmState } from "./security-policy";
import type { Tenant } from "./tenant";

/**
 * Confirmation before anything destructive.
 *
 * A destructive tool asks the user to TYPE a word (for example the member's email)
 * before it acts. The server is stateless, so the context of the question travels to
 * the client and back in `requestState`, which comes back as attacker-controlled input.
 * It is therefore sealed: an HMAC (key in the REQUEST_STATE_SECRET secret) over the
 * tool name and a hash of its arguments, bound to this company and user, with a short
 * expiry. A retry whose state is missing, changed, expired or from another user is
 * refused, and the SDK answers it with a fixed "Invalid or expired requestState".
 *
 * Clients that cannot show an elicitation form get a two-call fallback: the first
 * call returns a summary and a sealed confirmation token, and the second call must
 * send that token back with the SAME arguments.
 */

const TTL_SECONDS = 300;

/** The codec for one caller. Created per request, so the company and user are in its binding. */
export function confirmationCodec(tenant: Pick<Tenant, "orgId" | "userId">) {
  return buildConfirmationCodec(env.REQUEST_STATE_SECRET, tenant);
}

/** Separate from the above so tests can build one with a key of their own. */
export function buildConfirmationCodec(key: string | undefined, tenant: Pick<Tenant, "orgId" | "userId">) {
  if (!key || key.length < 32) {
    throw new Error("REQUEST_STATE_SECRET is not set (32+ characters). Set it with `wrangler secret put REQUEST_STATE_SECRET`.");
  }
  return createRequestStateCodec<ConfirmState>({
    key,
    ttlSeconds: TTL_SECONDS,
    // A state minted for one company+user is rejected for anyone else.
    bind: () => `${tenant.orgId}\u0000${tenant.userId}`,
  });
}

export type ConfirmOptions = {
  server: McpServer;
  ctx: ServerContext;
  tenant: Tenant;
  tool: string;
  /** The tool's arguments, as received. */
  args: Record<string, unknown>;
  /** What will happen, in plain words. */
  summary: string;
  /** The word the user must type to confirm. */
  word: string;
};

const refuse = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

/**
 * Returns null when the action is confirmed and may go ahead, or the result to
 * return to the client instead (a question, a token, or a refusal).
 */
export async function confirmDestructive(options: ConfirmOptions) {
  const { server, ctx, tenant, tool, args, summary, word } = options;
  const codec = confirmationCodec(tenant);
  const argsHash = await hashArguments(args);

  // Fallback round 2: the client sent back the sealed token with the same arguments.
  const token = typeof args.confirmationToken === "string" ? args.confirmationToken : undefined;
  if (token) {
    let state: ConfirmState;
    try {
      state = await codec.verify(token, ctx);
    } catch {
      return refuse("That confirmation token is invalid or expired. Nothing was changed. Start again.");
    }
    return state.tool === tool && state.argsHash === argsHash
      ? null
      : refuse("That confirmation token was issued for a different action. Nothing was changed.");
  }

  // Elicitation round 2: the SDK has already verified the sealed state (bad, changed,
  // expired or another user's state never reaches this point).
  const sealed = ctx.mcpReq.requestState<ConfirmState>();
  if (sealed !== undefined) {
    if (sealed.tool !== tool || sealed.argsHash !== argsHash) {
      return refuse("The confirmation was for a different action. Nothing was changed.");
    }
    const answer = acceptedContent(ctx.mcpReq.inputResponses, "confirm");
    return confirmationMatches(answer?.confirmation, word) ? null : refuse(`Not confirmed: you must type exactly "${word}". Nothing was changed.`);
  }

  // Round 1. Ask with a form if the client can show one.
  const state: ConfirmState = { tool, argsHash };
  if (server.server.getClientCapabilities()?.elicitation) {
    return inputRequired({
      inputRequests: {
        confirm: inputRequired.elicit({
          message: `${summary} To confirm, type: ${word}`,
          requestedSchema: z.object({ confirmation: z.string().max(200).describe(`Type ${word} to confirm`) }),
        }),
      },
      requestState: await codec.mint(state, ctx),
    });
  }

  // No elicitation: two calls. Return the summary and a sealed token.
  const sealedToken = await codec.mint(state, ctx);
  return {
    content: [
      {
        type: "text" as const,
        text: `${summary} Nothing has been changed yet. To confirm, ask the user, then call ${tool} again with the same arguments plus confirmationToken: ${sealedToken}`,
      },
    ],
    structuredContent: { confirmationRequired: true, confirmationToken: sealedToken, expiresInSeconds: TTL_SECONDS },
  };
}

/** The verify hook for `new McpServer(..., { requestState: { verify } })`. */
export function requestStateVerifier(tenant: Pick<Tenant, "orgId" | "userId">) {
  // Built on use, so a server without the secret still serves everything that needs no confirmation.
  return (state: string, ctx: ServerContext) => confirmationCodec(tenant).verify(state, ctx);
}