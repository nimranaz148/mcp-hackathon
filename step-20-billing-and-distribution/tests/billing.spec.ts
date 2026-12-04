/// <reference types="vite/client" />
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  COSTS,
  consume,
  decideEvent,
  importUnits,
  isLargeShare,
  monthKey,
  parseStripeEvent,
  PLANS,
  reportUnits,
  verifyStripeSignature,
  type LinkedCompany,
  type StripeEvent,
} from "../src/billing-logic";
import { tenantObjectName } from "../src/tenant";
import type { UserState } from "../src/user-state";

const NOW = Date.UTC(2026, 11, 15); // 2026-12-15
const SECRET = "whsec_test_secret";

async function sign(body: string, timestamp: number, secret = SECRET): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
  return `t=${timestamp},v1=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

const event = (patch: Partial<StripeEvent> = {}): StripeEvent => ({
  id: "evt_1",
  type: "checkout.session.completed",
  created: 2000,
  object: { id: "cs_A", subscription: "sub_A", customer: "cus_A" },
  ...patch,
});
const companyA: LinkedCompany = { orgId: "org-a", planOnSession: "pro", currentEventCreated: 1000 };

// ---------------------------------------------------------------------------
describe("plans and usage", () => {
  it("has three plans, each larger than the last", () => {
    expect(PLANS.free.monthlyUnits).toBeLessThan(PLANS.pro.monthlyUnits);
    expect(PLANS.pro.monthlyUnits).toBeLessThan(PLANS.business.monthlyUnits);
    expect(PLANS.free.imports || PLANS.free.reports).toBe(false);
    expect(PLANS.pro.imports && PLANS.pro.reports).toBe(true);
  });

  it("keeps the code's plans and the database's plans the same", () => {
    const sql = (import.meta.glob("../db/migrations/0016_billing.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>)["../db/migrations/0016_billing.sql"];
    for (const p of Object.values(PLANS)) {
      expect(sql).toContain(`('${p.id}', '${p.name}', ${p.monthlyUnits}, ${p.imports}, ${p.reports}, ${p.priceCents})`);
    }
  });

  it("counts units and refuses a call that would pass the limit, changing nothing", () => {
    let usage = undefined as ReturnType<typeof consume>["next"] | undefined;
    for (let i = 0; i < PLANS.free.monthlyUnits; i++) {
      const r = consume(usage, PLANS.free, 1, NOW);
      expect(r.allowed).toBe(true);
      usage = r.next;
    }
    const over = consume(usage, PLANS.free, 1, NOW);
    expect(over.allowed).toBe(false);
    expect(over.next).toEqual(usage);
    // A big action that does not fit is refused whole, even with units left.
    expect(consume({ month: monthKey(NOW), used: 150 }, PLANS.free, 100, NOW).allowed).toBe(false);
  });

  it("starts a fresh count each calendar month", () => {
    const december = { month: "2026-12", used: PLANS.free.monthlyUnits };
    expect(consume(december, PLANS.free, 1, NOW).allowed).toBe(false);
    expect(consume(december, PLANS.free, 1, Date.UTC(2027, 0, 2)).allowed).toBe(true);
  });

  it("prices heavy work: a report per year covered, an import per ten rows", () => {
    expect(reportUnits(1)).toBe(COSTS.reportPerYear);
    expect(reportUnits(3)).toBe(3 * COSTS.reportPerYear);
    expect(importUnits(1)).toBe(1);
    expect(importUnits(10)).toBe(1);
    expect(importUnits(11)).toBe(2);
  });

  it("flags an action that is a large share of what is left", () => {
    expect(isLargeShare({ month: "2026-12", used: 0 }, PLANS.pro, 50, NOW)).toBe(false);
    expect(isLargeShare({ month: "2026-12", used: 4900 }, PLANS.pro, 50, NOW)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe("Stripe signature", () => {
  const body = JSON.stringify({ id: "evt_1" });

  it("accepts a correct signature on the raw body", async () => {
    expect(await verifyStripeSignature(body, await sign(body, 1_000_000), SECRET, 1_000_100)).toBe(true);
  });

  it("refuses a changed body, a wrong secret, an old timestamp and a missing header", async () => {
    const header = await sign(body, 1_000_000);
    expect(await verifyStripeSignature(body + " ", header, SECRET, 1_000_100)).toBe(false);
    expect(await verifyStripeSignature(body, header, "whsec_other", 1_000_100)).toBe(false);
    expect(await verifyStripeSignature(body, header, SECRET, 1_000_000 + 3600)).toBe(false);
    expect(await verifyStripeSignature(body, null, SECRET, 1_000_100)).toBe(false);
    expect(await verifyStripeSignature(body, "t=1000000", SECRET, 1_000_100)).toBe(false);
    expect(await verifyStripeSignature(body, header, "", 1_000_100)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("what a Stripe event is allowed to do", () => {
  it("upgrades the company that OUR record links to the session", () => {
    expect(decideEvent(event(), companyA, false)).toMatchObject({ action: "set-plan", plan: "pro", subscriptionId: "sub_A" });
  });

  it("changes nothing for a session no company is linked to (metadata naming company B is never read)", () => {
    // The event carries no company at all in what we parse: only OUR link decides, and there is none.
    expect(decideEvent(event(), null, false).action).toBe("ignore");
    const raw = JSON.stringify({ id: "evt_2", type: "checkout.session.completed", created: 5, data: { object: { id: "cs_B", metadata: { org_id: "org-b" }, client_reference_id: "org-b" } } });
    const parsed = parseStripeEvent(raw)!;
    expect(JSON.stringify(parsed)).not.toContain("org-b");
  });

  it("applies the same event once", () => {
    expect(decideEvent(event(), companyA, true)).toMatchObject({ action: "ignore", reason: "duplicate event" });
  });

  it("does not let an older event undo a newer one", () => {
    const newer: LinkedCompany = { ...companyA, currentEventCreated: 5000 };
    expect(decideEvent(event({ type: "customer.subscription.deleted", created: 4000 }), newer, false).action).toBe("ignore");
    expect(decideEvent(event({ type: "customer.subscription.deleted", created: 6000 }), newer, false)).toMatchObject({ action: "set-plan", plan: "free" });
  });

  it("drops the company to free when the subscription is cancelled or unpaid", () => {
    expect(decideEvent(event({ type: "customer.subscription.deleted" }), companyA, false)).toMatchObject({ plan: "free" });
    expect(decideEvent(event({ type: "customer.subscription.updated", object: { id: "sub_A", status: "unpaid" } }), companyA, false)).toMatchObject({ plan: "free" });
    expect(decideEvent(event({ type: "customer.subscription.updated", object: { id: "sub_A", status: "active" } }), companyA, false).action).toBe("ignore");
  });

  it("ignores event types that do not change the plan", () => {
    expect(decideEvent(event({ type: "charge.succeeded" }), companyA, false).action).toBe("ignore");
  });

  it("reads only the fields it needs and survives bad input", () => {
    expect(parseStripeEvent("not json")).toBeNull();
    expect(parseStripeEvent(JSON.stringify({ id: 1 }))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe("the company's Durable Object (runs in the Workers runtime)", () => {
  const company = (orgId: string) => {
    const ns = env.USER_STATE as DurableObjectNamespace<UserState>;
    return ns.get(ns.idFromName(tenantObjectName({ orgId, userId: "-" }, "company"))) as DurableObjectStub<UserState>;
  };

  it("cannot be taken past the limit by twenty simultaneous calls", async () => {
    const stub = company(`org-race-${crypto.randomUUID()}`);
    // A free company has 200 units. Spend 190, then fire 20 calls at once for 1 unit each.
    expect((await stub.useUnits(190)).allowed).toBe(true);
    const results = await Promise.all(Array.from({ length: 20 }, () => stub.useUnits(1)));
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect((await stub.getUsage()).used).toBe(200);
  });

  it("keeps one company's usage and plan apart from another's", async () => {
    const a = company(`org-a-${crypto.randomUUID()}`);
    const b = company(`org-b-${crypto.randomUUID()}`);
    await a.setPlan("business");
    await a.useUnits(5);
    expect((await b.getPlan())).toBe("free");
    expect((await b.getUsage()).used).toBe(0);
  });

  it("lets a plan change (from the webhook) take effect on the very next call", async () => {
    const stub = company(`org-up-${crypto.randomUUID()}`);
    expect((await stub.useUnits(PLANS.free.monthlyUnits)).allowed).toBe(true);
    expect((await stub.useUnits(1)).allowed).toBe(false);
    await stub.setPlan("pro");
    expect((await stub.useUnits(1)).allowed).toBe(true);
  });

  it("after a cancellation, queued work sees the plan without imports or reports", async () => {
    const stub = company(`org-cancel-${crypto.randomUUID()}`);
    await stub.setPlan("pro");
    expect(PLANS[await stub.getPlan()].imports).toBe(true);
    await stub.setPlan("free"); // what the webhook does on customer.subscription.deleted
    expect(PLANS[await stub.getPlan()].imports).toBe(false);
    expect(PLANS[await stub.getPlan()].reports).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("source checks", () => {
  const sources = import.meta.glob("../src/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const read = (name: string) => Object.entries(sources).find(([p]) => p.endsWith(`/${name}`))![1];

  it("lets only an admin start a checkout, and refuses a member", () => {
    const tools = read("billing-tools.ts");
    expect(tools).toContain("!isAdmin(tenant)");
    expect(tools).toContain("only company admins can change the company's plan");
  });

  it("checks Stripe's signature before it reads anything from the event", () => {
    const billing = read("billing.ts");
    expect(billing.indexOf("verifyStripeSignature")).toBeGreaterThan(-1);
    expect(billing.indexOf("verifyStripeSignature")).toBeLessThan(billing.indexOf("parseStripeEvent(raw)"));
  });

  it("finds the company from OUR billing_links record, never from metadata or the client", () => {
    const billing = read("billing.ts");
    expect(billing).toContain("from public.billing_links where");
    expect(billing).not.toMatch(/metadata|client_reference_id/);
  });

  it("records the event id last, so a failure is retried", () => {
    const billing = read("billing.ts");
    expect(billing.indexOf("setPlan(decision.plan)")).toBeLessThan(billing.indexOf("insert into public.stripe_events"));
  });

  it("meters every tool call except the two that must work over the limit", () => {
    const secure = read("secure.ts");
    expect(secure).toContain('new Set(["get_my_plan", "upgrade_plan"])');
    expect(secure).toContain("meter(tenant, 1)");
  });

  it("checks the plan again at run time in the import consumer and the report Workflow", () => {
    expect(read("import-consumer.ts")).toContain('planAllows(envelope.orgId, "imports")');
    expect(read("report-workflow.ts").match(/planAllows\(envelope\.orgId, "reports"\)/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("never asks for card details: no card, cvc or payment form anywhere", () => {
    const all = Object.values(sources).join("\n");
    const widgets = import.meta.glob("../widgets/src/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    for (const text of [all, Object.values(widgets).join("\n")]) {
      // Card fields only. (Token "expiry" in comments and Better Auth's own sign-in password box are not card forms.)
      expect(text).not.toMatch(/card.?number|\bcvc\b|\bcvv\b|card.?expir/i);
    }
    expect(Object.values(widgets).join("\n")).not.toMatch(/type="password"/i);
  });

  it("keeps Stripe keys in secrets, not in the config", () => {
    const wrangler = (import.meta.glob("../wrangler.jsonc", { query: "?raw", import: "default", eager: true }) as Record<string, string>)["../wrangler.jsonc"];
    expect(wrangler).not.toMatch(/sk_(test|live)_|whsec_/);
  });
});