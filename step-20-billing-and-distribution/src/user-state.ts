import { DurableObject } from "cloudflare:workers";
import { consume as consumeUnits, isPlanId, monthKey, PLANS, type PlanId, type Usage } from "./billing-logic";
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
  // -- Billing (step 20) ------------------------------------------------------------
  // On the company's object (`org:<orgId>`): the plan the company is on, and its usage
  // this month. One object handles one call at a time, so twenty tool calls arriving
  // together are counted one by one and can never take the company past its limit.

  async getPlan(): Promise<PlanId> {
    const stored = await this.ctx.storage.get<string>("plan");
    // A company with no Stripe subscription is on the free plan, unless this deployment sets DEFAULT_PLAN (a DEMO setting for staging, so imports and reports can be tried without paying).
    if (isPlanId(stored)) return stored;
    return isPlanId(this.env.DEFAULT_PLAN) ? this.env.DEFAULT_PLAN : "free";
  }

  /** Called by the Stripe webhook handler once the database has the new plan. */
  async setPlan(plan: PlanId): Promise<void> {
    await this.ctx.storage.put("plan", plan);
  }

  /** Uses `units` of this month's allowance, or changes nothing if that would pass the limit. */
  async useUnits(units: number): Promise<{ allowed: boolean; used: number; limit: number; plan: PlanId }> {
    const plan = await this.getPlan();
    const result = consumeUnits(await this.ctx.storage.get<Usage>("usage"), PLANS[plan], units, Date.now());
    if (result.allowed) await this.ctx.storage.put("usage", result.next);
    return { allowed: result.allowed, used: result.used, limit: result.limit, plan };
  }

  async getUsage(): Promise<{ plan: PlanId; used: number; limit: number; month: string }> {
    const plan = await this.getPlan();
    const stored = await this.ctx.storage.get<Usage>("usage");
    const month = monthKey(Date.now());
    return { plan, used: stored && stored.month === month ? stored.used : 0, limit: PLANS[plan].monthlyUnits, month };
  }

  async claimThreshold(month: string): Promise<boolean> {
    if ((await this.ctx.storage.get<string>("lastThresholdMonth")) === month) return false;
    await this.ctx.storage.put("lastThresholdMonth", month);
    return true;
  }
}