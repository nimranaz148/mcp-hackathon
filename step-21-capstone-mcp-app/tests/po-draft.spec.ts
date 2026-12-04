import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { applyAdd, checkWindow, DRAFT_TTL_MS, emptyDraft, isStale, MAX_DRAFT_LINES, missingForSubmit, RATE_LIMIT } from "../src/po-draft-logic";
import { tenantObjectName } from "../src/tenant";
import type { UserState } from "../src/user-state";

const NOW = 1_700_000_000_000;

describe("purchase-order draft rules", () => {
  it("adds lines, merges the same product, keeps the supplier", () => {
    const a = applyAdd(emptyDraft(NOW), { productId: "p1", quantity: 2, supplierId: "sup-a" }, NOW);
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    const b = applyAdd(a.draft, { productId: "p1", quantity: 3 }, NOW + 1);
    expect(b.ok && b.draft.lines).toEqual([{ productId: "p1", quantity: 5 }]);
    expect(b.ok && b.draft.supplierId).toBe("sup-a");
  });

  it("refuses a second supplier in the same draft, a bad quantity and a too-long draft", () => {
    const a = applyAdd(emptyDraft(NOW), { productId: "p1", quantity: 2, supplierId: "sup-a" }, NOW);
    if (!a.ok) throw new Error("setup");
    expect(applyAdd(a.draft, { productId: "p2", quantity: 1, supplierId: "sup-b" }, NOW).ok).toBe(false);
    expect(applyAdd(emptyDraft(NOW), { productId: "p", quantity: 0 }, NOW).ok).toBe(false);
    let draft = emptyDraft(NOW);
    for (let i = 0; i < MAX_DRAFT_LINES; i++) {
      const next = applyAdd(draft, { productId: `p${i}`, quantity: 1 }, NOW);
      if (next.ok) draft = next.draft;
    }
    expect(applyAdd(draft, { productId: "extra", quantity: 1 }, NOW).ok).toBe(false);
  });

  it("says what is missing, and expires after a day", () => {
    expect(missingForSubmit(emptyDraft(NOW))).toHaveLength(2);
    expect(isStale(emptyDraft(NOW), NOW + DRAFT_TTL_MS)).toBe(true);
    expect(isStale(emptyDraft(NOW), NOW + DRAFT_TTL_MS - 1)).toBe(false);
  });
});

describe("rate limit window", () => {
  it("allows 20 a minute, then refuses with a retry time, then starts fresh", () => {
    let state: { windowStart: number; count: number } | undefined;
    for (let i = 0; i < RATE_LIMIT.limit; i++) {
      const r = checkWindow(state, NOW + i);
      expect(r.allowed).toBe(true);
      state = r.next;
    }
    const blocked = checkWindow(state, NOW + 1000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(checkWindow(state, NOW + RATE_LIMIT.windowMs).allowed).toBe(true);
  });
});

describe("UserState object (runs in the Workers runtime)", () => {
  const stub = (name: string) => env.USER_STATE.get(env.USER_STATE.idFromName(name)) as DurableObjectStub<UserState>;

  it("never shares an object between the same user id in two companies", async () => {
    const a = tenantObjectName({ orgId: "org-a", userId: "same" });
    const b = tenantObjectName({ orgId: "org-b", userId: "same" });
    expect(a).not.toBe(b);
    await stub(a).add({ productId: "p1", quantity: 2, supplierId: "sup-a" });
    expect((await stub(a).view()).lines).toHaveLength(1);
    expect((await stub(b).view()).lines).toHaveLength(0);
    await stub(a).clear();
  });

  it("refuses the 21st write call in a minute", async () => {
    const name = tenantObjectName({ orgId: "org-rate", userId: `u-${crypto.randomUUID()}` });
    for (let i = 0; i < RATE_LIMIT.limit; i++) expect((await stub(name).hit()).allowed).toBe(true);
    expect((await stub(name).hit()).allowed).toBe(false);
  });
});