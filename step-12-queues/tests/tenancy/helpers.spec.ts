import { describe, expect, it } from "vitest";
import { newEnvelope, parseEnvelope, tenantKey, tenantObjectName } from "../../src/tenant";

describe("tenantKey", () => {
  it("starts every key with the company", () => {
    expect(tenantKey({ orgId: "acme" }, "settings")).toBe("org:acme:settings");
    expect(tenantKey({ orgId: "acme" }, "draft", "ord-1")).toBe("org:acme:draft:ord-1");
  });

  it("gives two companies different keys for the same thing", () => {
    expect(tenantKey({ orgId: "a" }, "settings")).not.toBe(tenantKey({ orgId: "b" }, "settings"));
  });

  it("refuses a part that could forge another segment", () => {
    expect(() => tenantKey({ orgId: "a" }, "x:org:b:settings")).toThrow();
    expect(() => tenantKey({ orgId: "a" }, "")).toThrow();
    expect(() => tenantKey({ orgId: "a" })).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("names per-user state from the verified company and user", () => {
    expect(tenantObjectName({ orgId: "acme", userId: "u1" })).toBe("org:acme:user:u1");
  });

  it("names company-wide state from the company alone", () => {
    expect(tenantObjectName({ orgId: "acme", userId: "u1" }, "company")).toBe("org:acme");
  });
});

describe("TenantEnvelope", () => {
  it("is built from the tenant and carries a request id", () => {
    const envelope = newEnvelope({ orgId: "acme", userId: "u1" }, "req-1");
    expect(envelope).toEqual({ orgId: "acme", userId: "u1", requestId: "req-1" });
  });

  it("generates a request id when none is given", () => {
    expect(newEnvelope({ orgId: "acme", userId: "u1" }).requestId.length).toBeGreaterThan(10);
  });

  it("accepts a valid envelope and rejects a message without a company", () => {
    expect(parseEnvelope({ orgId: "acme", userId: "u1", requestId: "r" }).orgId).toBe("acme");
    expect(() => parseEnvelope({ userId: "u1", requestId: "r" })).toThrow();
    expect(() => parseEnvelope({ orgId: "", userId: "u1", requestId: "r" })).toThrow();
  });
});
