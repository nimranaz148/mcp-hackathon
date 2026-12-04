/**
 * The rules of a purchase-order DRAFT and of the per-user rate limit, as plain functions
 * (no Cloudflare imports), so they are unit-tested. The Durable Object only stores them.
 */

export const MAX_DRAFT_LINES = 40;
export const MAX_QUANTITY = 100_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const RATE_LIMIT = { limit: 20, windowMs: 60_000 } as const;
export const READ_RATE_LIMIT = { limit: 120, windowMs: 60_000 } as const;

export type DraftLine = { productId: string; quantity: number };
export type PoDraft = { supplierId: string | null; note: string | null; lines: DraftLine[]; touchedAt: number };

export const emptyDraft = (now: number): PoDraft => ({ supplierId: null, note: null, lines: [], touchedAt: now });

export type AddInput = { productId: string; quantity: number; supplierId?: string; note?: string };

export function applyAdd(draft: PoDraft, input: AddInput, now: number): { ok: true; draft: PoDraft } | { ok: false; message: string } {
  if (!Number.isInteger(input.quantity) || input.quantity <= 0 || input.quantity > MAX_QUANTITY) {
    return { ok: false, message: `Quantity must be a whole number from 1 to ${MAX_QUANTITY}.` };
  }
  if (input.supplierId && draft.supplierId && input.supplierId !== draft.supplierId && draft.lines.length > 0) {
    return { ok: false, message: "A purchase order has one supplier. Submit or clear this draft before starting one for another supplier." };
  }
  const existing = draft.lines.find((l) => l.productId === input.productId);
  if (!existing && draft.lines.length >= MAX_DRAFT_LINES) {
    return { ok: false, message: `A draft can hold at most ${MAX_DRAFT_LINES} products.` };
  }
  const lines = existing
    ? draft.lines.map((l) => (l.productId === input.productId ? { ...l, quantity: l.quantity + input.quantity } : l))
    : [...draft.lines, { productId: input.productId, quantity: input.quantity }];
  if (lines.some((l) => l.quantity > MAX_QUANTITY)) return { ok: false, message: `A line cannot exceed ${MAX_QUANTITY} units.` };
  return { ok: true, draft: { supplierId: input.supplierId ?? draft.supplierId, note: input.note ?? draft.note, lines, touchedAt: now } };
}

export function missingForSubmit(draft: PoDraft): string[] {
  const missing: string[] = [];
  if (!draft.supplierId) missing.push("a supplier (call add_to_po_draft with supplierId)");
  if (draft.lines.length === 0) missing.push("at least one product line");
  return missing;
}

export const isStale = (draft: PoDraft, now: number): boolean => now - draft.touchedAt >= DRAFT_TTL_MS;

export type RateWindow = { windowStart: number; count: number };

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