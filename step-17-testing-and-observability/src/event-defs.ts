/**
 * The Events extension (io.modelcontextprotocol/events) as plain functions: what
 * events exist, how a poll behaves, and how a webhook is signed and checked.
 * No Cloudflare imports, so it is unit-tested directly.
 *
 * Built from the extension overview and SEP-3415 (modelcontextprotocol.io). The
 * normative spec is github.com/modelcontextprotocol/ext-events; check field names
 * and error codes against it. Only the wire shapes in this file and events.ts
 * should need to change.
 *
 * Delivery modes offered: poll and webhook. Both suit a stateless Worker. Push
 * (events/stream) needs a long-lived stream per client, which a stateless /mcp
 * handler does not keep, so it is not offered.
 */

export const EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";

export const EVENT_NAMES = ["order.created", "sales.threshold_reached"] as const;
export type EventName = (typeof EVENT_NAMES)[number];

export type EventDescriptor = {
  name: EventName;
  description: string;
  delivery: ("poll" | "webhook")[];
  inputSchema: Record<string, unknown>;
  payloadSchema: Record<string, unknown>;
};

/**
 * Event design: small, meaningful, actionable. Payloads carry IDs and numbers, never
 * full records or personal data, and a receiver fetches more with a tool if it needs
 * it. Payloads are also untrusted input to a model, so they hold no free text a user
 * could have written except the customer's display name.
 */
export const EVENT_DESCRIPTORS: EventDescriptor[] = [
  {
    name: "order.created",
    description: "An order was created in your company. Carries the order id, its total and the customer's name.",
    delivery: ["poll", "webhook"],
    inputSchema: {
      type: "object",
      properties: { minTotal: { type: "number", minimum: 0, description: "Only orders with a total of at least this." } },
      additionalProperties: false,
    },
    payloadSchema: {
      type: "object",
      properties: { orderId: { type: "string" }, total: { type: "number" }, customerName: { type: "string" } },
      required: ["orderId", "total", "customerName"],
    },
  },
  {
    name: "sales.threshold_reached",
    description: "This month's sales reached the company's sales threshold (set with update_company_settings). Sent once per month.",
    delivery: ["poll", "webhook"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: {
      type: "object",
      properties: { month: { type: "string", description: "YYYY-MM" }, total: { type: "number" }, threshold: { type: "number" } },
      required: ["month", "total", "threshold"],
    },
  },
];

export const isEventName = (value: unknown): value is EventName => EVENT_NAMES.includes(value as EventName);

// ---------------------------------------------------------------------------
// Poll
// ---------------------------------------------------------------------------

export const POLL_DEFAULT_MAX_EVENTS = 50;
export const POLL_MAX_EVENTS = 100;
export const NEXT_POLL_MS = 30_000;
export const DEFAULT_MAX_AGE_MS = 5 * 60 * 1000;
export const MAX_AGE_LIMIT_MS = 7 * 24 * 60 * 60 * 1000;

/** The cursor is the event's sequence number, as text. Opaque to clients. */
export const toCursor = (seq: number | string): string => String(seq);

/** Reads a cursor back. Null for a missing or malformed one (the first poll). */
export function fromCursor(cursor: unknown): number | null {
  if (typeof cursor !== "string" || !/^\d{1,18}$/.test(cursor)) return null;
  return Number(cursor);
}

export function clampPoll(params: { maxEvents?: unknown; maxAgeMs?: unknown }): { maxEvents: number; maxAgeMs: number } {
  const n = Number(params.maxEvents);
  const a = Number(params.maxAgeMs);
  return {
    maxEvents: Number.isInteger(n) && n > 0 ? Math.min(n, POLL_MAX_EVENTS) : POLL_DEFAULT_MAX_EVENTS,
    maxAgeMs: Number.isFinite(a) && a > 0 ? Math.min(a, MAX_AGE_LIMIT_MS) : DEFAULT_MAX_AGE_MS,
  };
}

/** Does this event match a subscription's arguments? */
export function matchesArguments(name: EventName, args: Record<string, unknown>, data: Record<string, unknown>): boolean {
  if (name === "order.created" && typeof args.minTotal === "number") {
    return Number(data.total) >= args.minTotal;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

export const MAX_SUBSCRIPTIONS_PER_USER = 5;
export const DEFAULT_SUBSCRIPTION_TTL_MS = 60 * 60 * 1000;
export const MAX_SUBSCRIPTION_TTL_MS = 24 * 60 * 60 * 1000;

/** `whsec_` plus base64 of 24 to 64 random bytes, chosen by the CLIENT. */
export function parseSecret(secret: unknown): Uint8Array | null {
  if (typeof secret !== "string" || !secret.startsWith("whsec_")) return null;
  try {
    const bytes = Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
    return bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * A webhook URL must be https and must not point inside our own network: no IP
 * literals, no localhost, no internal names, no credentials in the URL, no odd
 * ports. (A fixed list can't catch a hostname that RESOLVES to a private address:
 * Workers cannot reach private ranges, and delivery never follows redirects.)
 */
export function checkWebhookUrl(raw: unknown): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof raw !== "string" || raw.length > 500) return { ok: false, reason: "url must be a string of at most 500 characters" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "url is not a valid URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "the webhook url must use https" };
  if (url.username || url.password) return { ok: false, reason: "the webhook url must not contain credentials" };
  if (url.port !== "" && url.port !== "443") return { ok: false, reason: "the webhook url must use the default https port" };
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".")) {
    return { ok: false, reason: "the webhook url must be a public hostname" };
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith("[")) {
    return { ok: false, reason: "the webhook url must use a hostname, not an IP address" };
  }
  return { ok: true, url };
}

const toHex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A stable id for one subscription: the same caller, url, event and arguments give the same id. */
export async function subscriptionId(userId: string, url: string, name: string, args: Record<string, unknown>): Promise<string> {
  const sorted = JSON.stringify(Object.fromEntries(Object.entries(args).sort(([a], [b]) => a.localeCompare(b))));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${userId}\n${url}\n${name}\n${sorted}`));
  return `sub_${toHex(digest).slice(0, 16)}`;
}

/** The Standard Webhooks signature: v1,base64(HMAC-SHA256(key, "<id>.<timestamp>.<body>")). */
export async function signWebhook(secret: Uint8Array, id: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", secret as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
}

/** What a receiver does: recompute the signature over the raw body, and refuse old timestamps. */
export async function verifyWebhook(
  secret: Uint8Array,
  headers: { id: string; timestamp: string; signature: string },
  body: string,
  nowSeconds: number,
  toleranceSeconds = 300,
): Promise<boolean> {
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > toleranceSeconds) return false;
  const expected = await signWebhook(secret, headers.id, ts, body);
  // Several signatures may be listed during secret rotation.
  return headers.signature.split(" ").some((candidate) => candidate === expected);
}

/** The id a webhook message keeps across retries, so a receiver can drop a duplicate. */
export const webhookMessageId = (eventId: string, subId: string): string => `msg_${eventId}_${subId}`;