import { DurableObject } from "cloudflare:workers";
import {
  applyAdd,
  checkWindow,
  READ_RATE_LIMIT,
  RATE_LIMIT,
  DRAFT_TTL_MS,
  emptyDraft,
  isStale,
  type AddInput,
  type Draft,
  type RateWindow,
} from "./draft-logic";

/**
 * One UserState object per signed-in user, named `org:<orgId>:user:<userId>`.
 *
 * It holds the small, strongly consistent things the stateless /mcp handler may not
 * keep in memory: the user's draft order and their rate-limit counter. All calls for
 * one name reach this one object, one at a time, so a counter can't be read stale.
 * It is NOT a business database: a submitted order is written to Neon, and the draft
 * is cleared only after that succeeds.
 *
 * The object never learns who it is from a caller: the Worker names it from the
 * verified company and user (tenantObjectName), so one user's object cannot be
 * reached with another user's name.
 */
export class UserState extends DurableObject<Env> {
  /** Reads the draft, or an empty one. */
  async view(): Promise<Draft> {
    return (await this.ctx.storage.get<Draft>("draft")) ?? emptyDraft(Date.now());
  }

  async add(input: AddInput): Promise<{ ok: true; draft: Draft } | { ok: false; message: string }> {
    const now = Date.now();
    const result = applyAdd(await this.view(), input, now);
    if (result.ok) {
      await this.ctx.storage.put("draft", result.draft);
      // Expire an abandoned draft: the alarm fires a day after the last change.
      await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    }
    return result;
  }

  async clear(): Promise<void> {
    await this.ctx.storage.delete("draft");
    await this.ctx.storage.deleteAlarm();
  }

  /**
   * Counts one call. Returns whether it may go ahead, and when to retry if not.
   * Writes and reads have separate counters and ceilings.
   */
  async hit(kind: "write" | "read" = "write"): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const key = kind === "read" ? "rate:read" : "rate";
    const limits = kind === "read" ? READ_RATE_LIMIT : RATE_LIMIT;
    const result = checkWindow(await this.ctx.storage.get<RateWindow>(key), Date.now(), limits.limit, limits.windowMs);
    if (result.allowed) await this.ctx.storage.put(key, result.next);
    return { allowed: result.allowed, retryAfterSeconds: result.retryAfterSeconds };
  }
  /**
   * Runs when the alarm fires. A draft changed since the alarm was set is kept and
   * the alarm moves to its own expiry. With no draft the object has nothing to do,
   * and when no requests arrive Cloudflare evicts it from memory: storage stays,
   * and the next call wakes it again.
   */
  async alarm(): Promise<void> {
    const draft = await this.ctx.storage.get<Draft>("draft");
    if (!draft) return;
    if (isStale(draft, Date.now())) {
      await this.ctx.storage.delete("draft");
    } else {
      await this.ctx.storage.setAlarm(draft.touchedAt + DRAFT_TTL_MS);
    }
  }

  // -- Events (step 15) -----------------------------------------------------------
  // A webhook subscription's signing secret lives only here, in the subscriber's own
  // object: the database index (sales.event_subscriptions) knows where to send, never
  // the secret.

  async setSecret(subscriptionId: string, secret: string): Promise<void> {
    await this.ctx.storage.put(`secret:${subscriptionId}`, secret);
  }

  async getSecret(subscriptionId: string): Promise<string | undefined> {
    return this.ctx.storage.get<string>(`secret:${subscriptionId}`);
  }

  async deleteSecret(subscriptionId: string): Promise<void> {
    await this.ctx.storage.delete(`secret:${subscriptionId}`);
  }

  /**
   * Company-wide state (used on the object named `org:<orgId>`): has the monthly
   * sales-threshold event already been sent for this month? Returns true exactly once
   * per month. One object handles one call at a time, so two orders arriving together
   * cannot both claim it.
   */
  async claimThreshold(month: string): Promise<boolean> {
    if ((await this.ctx.storage.get<string>("lastThresholdMonth")) === month) return false;
    await this.ctx.storage.put("lastThresholdMonth", month);
    return true;
  }
}