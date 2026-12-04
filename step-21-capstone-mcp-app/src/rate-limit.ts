import { env } from "cloudflare:workers";
import { RATE_LIMIT, READ_RATE_LIMIT } from "./po-draft-logic";
import { tenantObjectName, type Tenant } from "./tenant";
import type { UserState } from "./user-state";

/** The signed-in user's UserState object: named from the verified company and user. */
export function getUserState(tenant: Pick<Tenant, "orgId" | "userId">): DurableObjectStub<UserState> {
  const ns = env.USER_STATE as DurableObjectNamespace<UserState>;
  return ns.get(ns.idFromName(tenantObjectName(tenant)));
}

/** Call first in every tool that writes. An error result when over the limit, else null. */
export async function rateLimited(tenant: Pick<Tenant, "orgId" | "userId">, kind: "write" | "read" = "write") {
  const { allowed, retryAfterSeconds } = await getUserState(tenant).hit(kind);
  if (allowed) return null;
  const limit = kind === "read" ? READ_RATE_LIMIT.limit : RATE_LIMIT.limit;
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