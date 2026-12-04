/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import {
  checkWebhookUrl,
  clampPoll,
  EVENT_DESCRIPTORS,
  fromCursor,
  matchesArguments,
  parseSecret,
  POLL_MAX_EVENTS,
  signWebhook,
  subscriptionId,
  toCursor,
  verifyWebhook,
  webhookMessageId,
} from "../src/event-defs";

const secret = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const secretText = "whsec_" + btoa(String.fromCharCode(...secret));

describe("event descriptors", () => {
  it("describes both events with a payload schema, and offers only poll and webhook", () => {
    expect(EVENT_DESCRIPTORS.map((e) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const e of EVENT_DESCRIPTORS) {
      expect(e.delivery).toEqual(["poll", "webhook"]);
      expect(e.payloadSchema).toHaveProperty("required");
    }
  });

  it("keeps payloads small: ids and numbers, no addresses or emails", () => {
    const text = JSON.stringify(EVENT_DESCRIPTORS.map((e) => e.payloadSchema));
    expect(text).not.toMatch(/email|phone|address/i);
  });
});

describe("poll", () => {
  it("round-trips a cursor and rejects a malformed one", () => {
    expect(fromCursor(toCursor(42))).toBe(42);
    expect(fromCursor(null)).toBeNull();
    expect(fromCursor("abc")).toBeNull();
    expect(fromCursor("1; drop table")).toBeNull();
  });

  it("clamps page size and age", () => {
    expect(clampPoll({ maxEvents: 100000 }).maxEvents).toBe(POLL_MAX_EVENTS);
    expect(clampPoll({}).maxEvents).toBe(50);
    expect(clampPoll({ maxAgeMs: -5 }).maxAgeMs).toBe(5 * 60 * 1000);
  });

  it("filters order.created by minTotal", () => {
    expect(matchesArguments("order.created", { minTotal: 1000 }, { total: 1500 })).toBe(true);
    expect(matchesArguments("order.created", { minTotal: 1000 }, { total: 999 })).toBe(false);
    expect(matchesArguments("sales.threshold_reached", {}, { total: 1 })).toBe(true);
  });
});

describe("webhook subscription", () => {
  it("accepts only whsec_ secrets of 24 to 64 bytes", () => {
    expect(parseSecret(secretText)).toHaveLength(32);
    expect(parseSecret("whsec_" + btoa("short"))).toBeNull();
    expect(parseSecret("nope")).toBeNull();
    expect(parseSecret(undefined)).toBeNull();
  });

  it("accepts a public https url and refuses everything that points inward", () => {
    expect(checkWebhookUrl("https://hooks.example.com/mcp").ok).toBe(true);
    for (const bad of [
      "http://hooks.example.com/mcp",
      "https://localhost/x",
      "https://127.0.0.1/x",
      "https://10.0.0.5/x",
      "https://[::1]/x",
      "https://metadata.internal/x",
      "https://intranet/x",
      "https://user:pw@hooks.example.com/x",
      "https://hooks.example.com:8443/x",
      "not a url",
    ]) {
      expect(checkWebhookUrl(bad).ok, bad).toBe(false);
    }
  });

  it("derives the same subscription id for the same caller, url, event and arguments, and differs per caller", async () => {
    const a = await subscriptionId("user-1", "https://h.example.com/x", "order.created", { minTotal: 5 });
    expect(await subscriptionId("user-1", "https://h.example.com/x", "order.created", { minTotal: 5 })).toBe(a);
    expect(await subscriptionId("user-2", "https://h.example.com/x", "order.created", { minTotal: 5 })).not.toBe(a);
    expect(a).toMatch(/^sub_[0-9a-f]{16}$/);
  });
});

describe("webhook signing and duplicates", () => {
  const body = '{"eventId":"evt_1"}';

  it("verifies a good signature and rejects a tampered body, a wrong secret and an old timestamp", async () => {
    const signature = await signWebhook(secret, "msg_1", 1_700_000_000, body);
    const headers = { id: "msg_1", timestamp: "1700000000", signature };
    expect(await verifyWebhook(secret, headers, body, 1_700_000_060)).toBe(true);
    expect(await verifyWebhook(secret, headers, body + " ", 1_700_000_060)).toBe(false);
    expect(await verifyWebhook(Uint8Array.from({ length: 32 }, () => 9), headers, body, 1_700_000_060)).toBe(false);
    expect(await verifyWebhook(secret, headers, body, 1_700_001_000)).toBe(false);
  });

  it("gives a retry the same webhook-id, so a receiver can drop the duplicate", () => {
    expect(webhookMessageId("evt_1", "sub_a")).toBe(webhookMessageId("evt_1", "sub_a"));
    expect(webhookMessageId("evt_1", "sub_a")).not.toBe(webhookMessageId("evt_1", "sub_b"));
  });
});

describe("tenant isolation (source checks)", () => {
  const sources = import.meta.glob("../src/{events,event-delivery}.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const all = Object.values(sources).join("\n");

  it("reads and writes events only for the caller's company", () => {
    expect(all).toContain("where org_id = $1 and name = $2 and seq > $3");
    expect(all).toContain("org_id = $1 and event_id = $2");
    expect(all).toContain("org_id = $1 and name = $2 and expires_at > now()");
  });

  it("re-checks the subscriber is still a member before every delivery", () => {
    expect(all).toContain("currentRole(env, envelope.orgId, sub.user_id)");
  });

  it("never follows a redirect and always uses a timeout when it calls a webhook", () => {
    expect(all.match(/redirect: "manual"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(all.match(/AbortSignal\.timeout/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the signing secret out of the database", () => {
    expect(all).not.toMatch(/insert into sales\.event_subscriptions[^`]*secret/);
  });
});