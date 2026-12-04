import { env } from "cloudflare:workers";
import { RATE_LIMIT, READ_RATE_LIMIT } from "./draft-logic";
import { tenantObjectName, type Tenant } from "./tenant";
import type { UserState } from "./user-state";

/**
 * The signed-in user's UserState object. The name comes from the verified company
 * and user (step 7's tenantObjectName), never from tool input, so two users can
 * never share an object, even with the same user id in different companies.
 */
export function getUserState(tenant: Pick<Tenant, "orgId" | "userId">): DurableObjectStub<UserState> {
  const namespace = env.USER_STATE as DurableObjectNamespace<UserState>;
  return namespace.get(namespace.idFromName(tenantObjectName(tenant)));
}

/**
 * Call this first in every tool that writes. Returns an error result to hand back
 * to the model when the user is over their limit, or null when the call may go on.
 */
export async function rateLimited(tenant: Pick<Tenant, "orgId" | "userId">, kind: "write" | "read" = "write") {
  const { allowed, retryAfterSeconds } = await getUserState(tenant).hit(kind);
  const limit = kind === "read" ? READ_RATE_LIMIT.limit : RATE_LIMIT.limit;
  if (allowed) return null;
  return {
    content: [
      {
        type: "text" as const,
        text: `Rate limit reached: at most ${limit} ${kind === "read" ? "lookups" : "changes"} per minute. Nothing was changed. Tell the user to wait ${retryAfterSeconds} second(s), then try again.`,
      },
    ],
    structuredContent: { rateLimited: true, retryAfterSeconds },
    isError: true,
  };
}