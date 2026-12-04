/**
 * Plans, usage and Stripe events as plain functions (no Cloudflare imports), so the
 * rules that protect the money are unit-tested.
 */

export type PlanId = "free" | "pro" | "business";

export type Plan = {
  id: PlanId;
  name: string;
  /** Units a company may use per calendar month. One tool call is one unit. */
  monthlyUnits: number;
  /** Whether bulk imports and sales reports (queued and long-running work) are included. */
  imports: boolean;
  reports: boolean;
  priceCents: number;
};

/** The same three plans as public.plans (migration 0016). A test keeps them in step. */
export const PLANS: Record<PlanId, Plan> = {
  free: { id: "free", name: "Free", monthlyUnits: 200, imports: false, reports: false, priceCents: 0 },
  pro: { id: "pro", name: "Pro", monthlyUnits: 5000, imports: true, reports: true, priceCents: 4900 },
  business: { id: "business", name: "Business", monthlyUnits: 50000, imports: true, reports: true, priceCents: 19900 },
};

export const isPlanId = (value: unknown): value is PlanId => value === "free" || value === "pro" || value === "business";

/** Units a heavier action costs, beyond the one for the call itself. */
export const COSTS = {
  /** A report reads a year of orders: 50 units per year covered. */
  reportPerYear: 50,
  /** An import costs one unit per ten rows, rounded up. */
  importRowsPerUnit: 10,
} as const;

export const reportUnits = (years: number): number => COSTS.reportPerYear * Math.max(1, years);
export const importUnits = (rows: number): number => Math.ceil(rows / COSTS.importRowsPerUnit);

/** "2026-12": the calendar month usage is counted in (UTC). */
export const monthKey = (now: number): string => new Date(now).toISOString().slice(0, 7);

export type Usage = { month: string; used: number };

/**
 * Tries to use `units`. All or nothing: a call that would pass the limit changes nothing,
 * so twenty calls arriving together can never take a company past it (the Durable Object
 * runs them one at a time).
 */
export function consume(
  usage: Usage | undefined,
  plan: Plan,
  units: number,
  now: number,
): { allowed: boolean; next: Usage; used: number; limit: number } {
  const month = monthKey(now);
  const current = usage && usage.month === month ? usage : { month, used: 0 };
  if (current.used + units > plan.monthlyUnits) {
    return { allowed: false, next: current, used: current.used, limit: plan.monthlyUnits };
  }
  const next = { month, used: current.used + units };
  return { allowed: true, next, used: next.used, limit: plan.monthlyUnits };
}

/** True when an action costing `units` would use at least a quarter of what is left. */
export const isLargeShare = (usage: Usage | undefined, plan: Plan, units: number, now: number): boolean => {
  const month = monthKey(now);
  const used = usage && usage.month === month ? usage.used : 0;
  const left = Math.max(1, plan.monthlyUnits - used);
  return units >= left * 0.25;
};

// ---------------------------------------------------------------------------
// Stripe
// ---------------------------------------------------------------------------

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

/** Constant-time comparison of two hex strings. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Checks Stripe's `Stripe-Signature` header ("t=...,v1=...") against the RAW request body:
 * HMAC-SHA256 of "<t>.<body>" with the endpoint's signing secret, and a timestamp no more
 * than five minutes old (so an old, captured webhook cannot be replayed).
 */
export async function verifyStripeSignature(rawBody: string, header: string | null, secret: string, nowSeconds: number, toleranceSeconds = 300): Promise<boolean> {
  if (!header || !secret) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const timestamp = parts.find(([k]) => k === "t")?.[1];
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!timestamp || signatures.length === 0 || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > toleranceSeconds) return false;
  const expected = await hmacHex(secret, `${timestamp}.${rawBody}`);
  return signatures.some((s) => safeEqual(s, expected));
}

/** What the handler needs from a Stripe event. Everything else in it is ignored. */
export type StripeEvent = {
  id: string;
  type: string;
  created: number;
  object: { id?: string; customer?: string; subscription?: string; status?: string };
};

export function parseStripeEvent(raw: string): StripeEvent | null {
  try {
    const event = JSON.parse(raw) as { id?: unknown; type?: unknown; created?: unknown; data?: { object?: Record<string, unknown> } };
    if (typeof event.id !== "string" || typeof event.type !== "string" || typeof event.created !== "number") return null;
    const o = event.data?.object ?? {};
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    return { id: event.id, type: event.type, created: event.created, object: { id: text(o.id), customer: text(o.customer), subscription: text(o.subscription), status: text(o.status) } };
  } catch {
    return null;
  }
}

/** What we know about the company the event belongs to, from OUR records (never from the event's metadata). */
export type LinkedCompany = { orgId: string; planOnSession: PlanId; currentEventCreated: number };

export type EventDecision =
  | { action: "ignore"; reason: string }
  | { action: "set-plan"; plan: PlanId; subscriptionId?: string; customerId?: string };

/**
 * Decides what a verified Stripe event does. The company comes only from `linked`, which
 * the caller found in billing_links by session or subscription id.
 */
export function decideEvent(event: StripeEvent, linked: LinkedCompany | null, alreadyProcessed: boolean): EventDecision {
  if (alreadyProcessed) return { action: "ignore", reason: "duplicate event" };
  if (!linked) return { action: "ignore", reason: "no company is linked to this session or subscription" };
  if (event.created <= linked.currentEventCreated) return { action: "ignore", reason: "older than the plan change already applied" };

  if (event.type === "checkout.session.completed") {
    return { action: "set-plan", plan: linked.planOnSession, subscriptionId: event.object.subscription, customerId: event.object.customer };
  }
  if (event.type === "customer.subscription.deleted") return { action: "set-plan", plan: "free" };
  if (event.type === "customer.subscription.updated" && ["canceled", "unpaid", "incomplete_expired"].includes(event.object.status ?? "")) {
    return { action: "set-plan", plan: "free" };
  }
  return { action: "ignore", reason: `event type ${event.type} does not change the plan` };
}