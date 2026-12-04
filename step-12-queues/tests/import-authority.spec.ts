import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { authorityNow } from "../src/authority";
import { seedCompany, seedMember } from "./tenancy/fixtures";

/**
 * Authority at run time (AGENTS.md): an import can run long after the request that started
 * it. These tests change the user's membership AFTER the work is queued and check that the
 * consumer's check (the same function it calls) sees the change on the very next look.
 */
const IMPORT_ROLES = new Set(["member", "admin", "owner"]);
const ask = (orgId: string, userId: string) => authorityNow(env, orgId, userId, IMPORT_ROLES, "import orders");

describe("an import re-checks the user at run time", () => {
  it("lets a current member's import go on", async () => {
    const orgId = await seedCompany("auth-ok");
    const m = await seedMember(orgId, "member");
    expect(await ask(orgId, m.userId)).toEqual({ allowed: true, role: "member" });
  });

  it("stops the import when the user is removed after it was queued", async () => {
    const orgId = await seedCompany("auth-removed");
    const m = await seedMember(orgId, "member");
    expect((await ask(orgId, m.userId)).allowed).toBe(true); // at request time

    await env.AUTH_DB.prepare("delete from member where userId = ?").bind(m.userId).run(); // mid-run

    const after = await ask(orgId, m.userId);
    expect(after.allowed).toBe(false);
    expect(!after.allowed && after.reason).toContain("no longer a member");
  });

  it("stops the import when the user is demoted below the right after it was queued", async () => {
    const orgId = await seedCompany("auth-demoted");
    const m = await seedMember(orgId, "admin");
    expect((await ask(orgId, m.userId)).allowed).toBe(true);

    await env.AUTH_DB.prepare("update member set role = 'viewer' where userId = ?").bind(m.userId).run();

    const after = await ask(orgId, m.userId);
    expect(after.allowed).toBe(false);
    expect(!after.allowed && after.reason).toContain("viewer");
  });

  it("never lets a member of company A authorise work in company B", async () => {
    const a = await seedCompany("auth-a");
    const b = await seedCompany("auth-b");
    const m = await seedMember(a, "admin");
    expect((await ask(b, m.userId)).allowed).toBe(false);
  });
});