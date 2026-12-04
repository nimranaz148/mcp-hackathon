/**
 * The rules of a draft order and a rate limit, as plain functions.
 *
 * The Durable Object (user-state.ts) only stores the result. Keeping the rules here,
 * with no Cloudflare imports, means they can be unit-tested without a runtime.
 */

export const MAX_DRAFT_LINES = 50;
export const MAX_QUANTITY = 100_000;
/** A draft left untouched this long is cleared by the object's alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export const RATE_LIMIT = { limit: 20, windowMs: 60_000 } as const;
/** Reads are cheaper, so they get a higher ceiling (step 16). */
export const READ_RATE_LIMIT = { limit: 120, windowMs: 60_000 } as const;

export type DraftLine = { productId: string; quantity: number };

export type Draft = {
  customerId: string | null;
  orderedOn: string | null;
  items: DraftLine[];
  /** When the draft last changed (ms since epoch); the alarm compares it with now. */
  touchedAt: number;
};

export const emptyDraft = (now: number): Draft => ({ customerId: null, orderedOn: null, items: [], touchedAt: now });

export type AddInput = {
  customerId?: string;
  orderedOn?: string;
  productId: string;
  quantity: number;
};

/** Adds a line (or more of the same product) and sets the header fields given. */
export function applyAdd(draft: Draft, input: AddInput, now: number): { ok: true; draft: Draft } | { ok: false; message: string } {
  if (!Number.isInteger(input.quantity) || input.quantity <= 0 || input.quantity > MAX_QUANTITY) {
    return { ok: false, message: `Quantity must be a whole number from 1 to ${MAX_QUANTITY}.` };
  }
  const existing = draft.items.find((i) => i.productId === input.productId);
  if (!existing && draft.items.length >= MAX_DRAFT_LINES) {
    return { ok: false, message: `A draft can hold at most ${MAX_DRAFT_LINES} different products. Submit or clear it first.` };
  }
  const items = existing
    ? draft.items.map((i) => (i.productId === input.productId ? { ...i, quantity: i.quantity + input.quantity } : i))
    : [...draft.items, { productId: input.productId, quantity: input.quantity }];
  if (items.some((i) => i.quantity > MAX_QUANTITY)) {
    return { ok: false, message: `A line cannot exceed ${MAX_QUANTITY} units.` };
  }
  return {
    ok: true,
    draft: {
      customerId: input.customerId ?? draft.customerId,
      orderedOn: input.orderedOn ?? draft.orderedOn,
      items,
      touchedAt: now,
    },
  };
}

/** What is still missing before a draft can become an order, in words for the model. */
export function missingForSubmit(draft: Draft): string[] {
  const missing: string[] = [];
  if (!draft.customerId) missing.push("a customer (call add_to_draft with customerId)");
  if (!draft.orderedOn) missing.push("an order date (call add_to_draft with orderedOn)");
  if (draft.items.length === 0) missing.push("at least one product line");
  return missing;
}

export const isStale = (draft: Draft, now: number): boolean => now - draft.touchedAt >= DRAFT_TTL_MS;

export type RateWindow = { windowStart: number; count: number };

/**
 * A fixed-window counter: at most `limit` calls per `windowMs`. The object keeps
 * one counter per user, and an object handles one call at a time, so two calls can
 * never both read a stale count.
 */
export function checkWindow(
  state: RateWindow | undefined,
  now: number,
  limit: number = RATE_LIMIT.limit,
  windowMs: number = RATE_LIMIT.windowMs,
): { allowed: boolean; next: RateWindow; retryAfterSeconds: number } {
  const current = state && now - state.windowStart < windowMs ? state : { windowStart: now, count: 0 };
  if (current.count >= limit) {
    return { allowed: false, next: current, retryAfterSeconds: Math.max(1, Math.ceil((current.windowStart + windowMs - now) / 1000)) };
  }
  return { allowed: true, next: { windowStart: current.windowStart, count: current.count + 1 }, retryAfterSeconds: 0 };
}