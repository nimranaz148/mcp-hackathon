import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  applyAdd,
  checkWindow,
  DRAFT_TTL_MS,
  emptyDraft,
  isStale,
  MAX_DRAFT_LINES,
  missingForSubmit,
  RATE_LIMIT,
} from "../src/draft-logic";
import { tenantObjectName } from "../src/tenant";
import type { UserState } from "../src/user-state";

const NOW = 1_700_000_000_000;

describe("draft rules", () => {
  it("adds lines, merges the same product and keeps header fields", () => {
    const first = applyAdd(emptyDraft(NOW), { productId: "p1", quantity: 2, customerId: "c1", orderedOn: "2026-12-01" }, NOW);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = applyAdd(first.draft, { productId: "p1", quantity: 3 }, NOW + 1);
    expect(second.ok && second.draft.items).toEqual([{ productId: "p1", quantity: 5 }]);
    expect(second.ok && second.draft.customerId).toBe("c1");
  });

  it("refuses a bad quantity and a too-long draft", () => {
    expect(applyAdd(emptyDraft(NOW), { productId: "p", quantity: 0 }, NOW).ok).toBe(false);
    expect(applyAdd(emptyDraft(NOW), { productId: "p", quantity: 1.5 }, NOW).ok).toBe(false);
    let draft = emptyDraft(NOW);
    for (let i = 0; i < MAX_DRAFT_LINES; i++) {
      const next = applyAdd(draft, { productId: `p${i}`, quantity: 1 }, NOW);
      if (next.ok) draft = next.draft;
    }
    expect(applyAdd(draft, { productId: "one-more", quantity: 1 }, NOW).ok).toBe(false);
  });

  it("says what is missing before a draft can be submitted", () => {
    expect(missingForSubmit(emptyDraft(NOW))).toHaveLength(3);
    const ready = applyAdd(emptyDraft(NOW), { productId: "p", quantity: 1, customerId: "c", orderedOn: "2026-12-01" }, NOW);
    expect(ready.ok && missingForSubmit(ready.draft)).toEqual([]);
  });

  it("calls a draft stale after a day without changes", () => {
    const draft = emptyDraft(NOW);
    expect(isStale(draft, NOW + DRAFT_TTL_MS - 1)).toBe(false);
    expect(isStale(draft, NOW + DRAFT_TTL_MS)).toBe(true);
  });
});

describe("rate limit window", () => {
  it("allows 20 calls a minute, then refuses with a retry time", () => {
    let state = undefined as ReturnType<typeof checkWindow>["next"] | undefined;
    for (let i = 0; i < RATE_LIMIT.limit; i++) {
      const r = checkWindow(state, NOW + i);
      expect(r.allowed).toBe(true);
      state = r.next;
    }
    const blocked = checkWindow(state, NOW + 1000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("starts a fresh window after a minute", () => {
    const full = { windowStart: NOW, count: RATE_LIMIT.limit };
    expect(checkWindow(full, NOW + RATE_LIMIT.windowMs).allowed).toBe(true);
  });
});

describe("UserState object (runs in the Workers runtime)", () => {
  const stub = (name: string) => env.USER_STATE.get(env.USER_STATE.idFromName(name)) as DurableObjectStub<UserState>;

  it("never shares an object between two users with the same user id in different companies", async () => {
    const a = tenantObjectName({ orgId: "org-a", userId: "same-user" });
    const b = tenantObjectName({ orgId: "org-b", userId: "same-user" });
    expect(a).not.toBe(b);

    await stub(a).add({ productId: "p1", quantity: 2, customerId: "c1", orderedOn: "2026-12-01" });
    expect((await stub(a).view()).items).toHaveLength(1);
    expect((await stub(b).view()).items).toHaveLength(0);
    await stub(a).clear();
  });

  it("keeps a draft between calls and clears it on request", async () => {
    const name = tenantObjectName({ orgId: "org-x", userId: `u-${crypto.randomUUID()}` });
    await stub(name).add({ productId: "p1", quantity: 1 });
    await stub(name).add({ productId: "p2", quantity: 4 });
    expect((await stub(name).view()).items).toHaveLength(2);
    await stub(name).clear();
    expect((await stub(name).view()).items).toHaveLength(0);
  });

  it("refuses the 21st write call in a minute", async () => {
    const name = tenantObjectName({ orgId: "org-rate", userId: `u-${crypto.randomUUID()}` });
    for (let i = 0; i < RATE_LIMIT.limit; i++) expect((await stub(name).hit()).allowed).toBe(true);
    const blocked = await stub(name).hit();
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });
});