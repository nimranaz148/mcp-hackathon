import { DurableObject } from "cloudflare:workers";
import { applyAdd, checkWindow, DRAFT_TTL_MS, emptyDraft, isStale, READ_RATE_LIMIT, RATE_LIMIT, type AddInput, type PoDraft, type RateWindow } from "./po-draft-logic";

/**
 * One UserState object per signed-in user, named `org:<orgId>:user:<userId>` by the Worker
 * from the verified company and user, never from tool input.
 *
 * It holds what a stateless /mcp handler may not keep in memory and that must be exactly
 * right: the user's purchase-order draft and their rate-limit counters. One object handles
 * one call at a time, so a counter can never be read stale. It is not a business database:
 * a submitted purchase order is written to Neon, and the draft is cleared only after that
 * succeeds. An alarm clears a draft left untouched for a day; with no requests the object
 * is evicted from memory, and its storage wakes it again on the next call.
 */
export class UserState extends DurableObject<Env> {
  async view(): Promise<PoDraft> {
    return (await this.ctx.storage.get<PoDraft>("draft")) ?? emptyDraft(Date.now());
  }

  async add(input: AddInput): Promise<{ ok: true; draft: PoDraft } | { ok: false; message: string }> {
    const now = Date.now();
    const result = applyAdd(await this.view(), input, now);
    if (result.ok) {
      await this.ctx.storage.put("draft", result.draft);
      await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    }
    return result;
  }

  async clear(): Promise<void> {
    await this.ctx.storage.delete("draft");
    await this.ctx.storage.deleteAlarm();
  }

  /** Counts one call. Writes and reads have separate counters and ceilings. */
  async hit(kind: "write" | "read" = "write"): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const key = kind === "read" ? "rate:read" : "rate";
    const limits = kind === "read" ? READ_RATE_LIMIT : RATE_LIMIT;
    const result = checkWindow(await this.ctx.storage.get<RateWindow>(key), Date.now(), limits.limit, limits.windowMs);
    if (result.allowed) await this.ctx.storage.put(key, result.next);
    return { allowed: result.allowed, retryAfterSeconds: result.retryAfterSeconds };
  }

  async alarm(): Promise<void> {
    const draft = await this.ctx.storage.get<PoDraft>("draft");
    if (!draft) return;
    if (isStale(draft, Date.now())) await this.ctx.storage.delete("draft");
    else await this.ctx.storage.setAlarm(draft.touchedAt + DRAFT_TTL_MS);
  }
}