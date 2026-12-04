/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { buildConfirmationCodec } from "../src/confirm";
import { ADMIN_TOOLS, confirmationMatches, forbiddenScope, hashArguments, requiredScope, scopeAllowed } from "../src/security-policy";

const KEY = "k".repeat(40);
const alice = { orgId: "org-a", userId: "alice" };
const bob = { orgId: "org-a", userId: "bob" };
const aliceElsewhere = { orgId: "org-b", userId: "alice" };
const ctx = {} as never;

describe("scopes", () => {
  it("makes approving and managing need admin, other writers write, readers read", () => {
    expect(requiredScope("approve_purchase_order", false)).toBe("sales:admin");
    expect(requiredScope("remove_member", false)).toBe("sales:admin");
    expect(requiredScope("record_stock_movement", false)).toBe("sales:write");
    expect(requiredScope("list_products", true)).toBe("sales:read");
    expect(ADMIN_TOOLS.has("approve_purchase_order")).toBe(true);
  });

  it("limits a token that names scopes, and leaves one that names none to the role checks", () => {
    expect(scopeAllowed(["sales:read"], "sales:write")).toBe(false);
    expect(scopeAllowed(["sales:admin"], "sales:write")).toBe(true);
    expect(scopeAllowed([], "sales:admin")).toBe(true);
    expect(forbiddenScope("sales:write").content[0].text).toContain("Forbidden (403)");
  });
});

describe("sealed confirmation state", () => {
  const state = { tool: "approve_purchase_order", argsHash: "abc" };

  it("round-trips for the same company and user, and refuses anyone else", async () => {
    const codec = buildConfirmationCodec(KEY, alice);
    expect(await codec.verify(await codec.mint(state, ctx), ctx)).toEqual(state);
    const sealed = await codec.mint(state, ctx);
    await expect(buildConfirmationCodec(KEY, bob).verify(sealed, ctx)).rejects.toThrow();
    await expect(buildConfirmationCodec(KEY, aliceElsewhere).verify(sealed, ctx)).rejects.toThrow();
    await expect(buildConfirmationCodec("z".repeat(40), alice).verify(sealed, ctx)).rejects.toThrow();
  });

  it("refuses forged, tampered and malformed state, and a missing secret", async () => {
    const codec = buildConfirmationCodec(KEY, alice);
    const [v, , mac] = (await codec.mint(state, ctx)).split(".");
    const forged = `${v}.${btoa(JSON.stringify({ p: { tool: "x", argsHash: "y" }, exp: 9_999_999_999 })).replace(/=/g, "")}.${mac}`;
    for (const bad of [forged, "garbage", ""]) await expect(codec.verify(bad, ctx)).rejects.toThrow();
    expect(() => buildConfirmationCodec(undefined, alice)).toThrow(/REQUEST_STATE_SECRET/);
  });

  it("binds the arguments and needs the exact word", async () => {
    expect(await hashArguments({ poId: "po-1" })).not.toBe(await hashArguments({ poId: "po-2" }));
    expect(await hashArguments({ poId: "po-1", confirmationToken: "t" })).toBe(await hashArguments({ poId: "po-1" }));
    expect(confirmationMatches("po-1", "po-1")).toBe(true);
    expect(confirmationMatches("PO-1", "po-1")).toBe(false);
  });
});

describe("destructive and spending tools ask first", () => {
  const sources = import.meta.glob("../src/{company-tools,purchase-tools}.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const all = Object.values(sources).join("\n");

  it("confirms approve, cancel and remove", () => {
    for (const tool of ["approve_purchase_order", "cancel_purchase_order", "remove_member"]) expect(all).toContain(`tool: "${tool}"`);
  });

  it("limits every writing tool with the per-user rate limit", () => {
    const writers = (all.match(/destructiveHint/g) ?? []).length;
    expect(writers).toBeGreaterThan(5);
    // Every tool that writes (readOnlyHint: false) must call the per-user rate limit.
    const writing = (all.match(/readOnlyHint: false/g) ?? []).length;
    expect(writing).toBeGreaterThan(5);
    expect((all.match(/await rateLimited\(tenant\)/g) ?? []).length).toBe(writing);
  });
});

describe("secrets", () => {
  const sources = import.meta.glob("../src/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

  it("never logs a secret, token or connection string", () => {
    for (const [path, source] of Object.entries(sources)) {
      for (const call of source.match(/console\.(log|error|warn|info)\([^;]*\);/gs) ?? []) {
        expect(call, `${path} logs something sensitive`).not.toMatch(/secret|password|authorization|bearer|connectionString|NEON_DATABASE_URL|BETTER_AUTH_SECRET|REQUEST_STATE_SECRET/i);
      }
    }
  });

  it("never forwards the user's token to another service", () => {
    for (const [path, source] of Object.entries(sources)) {
      if (path.endsWith("/index.ts")) continue;
      expect(source, `${path} must not forward an Authorization header`).not.toMatch(/headers[^;]*authorization/i);
    }
  });

  it("holds no secret in the wrangler config", () => {
    const wrangler = (import.meta.glob("../wrangler.jsonc", { query: "?raw", import: "default", eager: true }) as Record<string, string>)["../wrangler.jsonc"];
    expect(wrangler.replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/postgres(ql)?:\/\/|SECRET"\s*:/i);
  });
});