import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { isAdmin, resolveTenant } from "../../src/tenant";
import { DEDICATED_BINDING, routeLookup, seedCompany, seedMember } from "./fixtures";

/**
 * One tenant context per request: the company comes from the verified token, and
 * membership and role are re-read from the database on every call.
 */

describe("tenant context", () => {
  it("carries company, user, role and tier, with the tier from the router", async () => {
    const shared = await seedCompany("shared");
    const dedicated = await seedCompany("dedicated");
    const sharedAdmin = await seedMember(shared, "admin");
    const dedicatedAdmin = await seedMember(dedicated, "admin");
    const routes = routeLookup({ [dedicated]: { tier: "enterprise", dbBinding: DEDICATED_BINDING } });

    const a = await resolveTenant(env, { sub: sharedAdmin.userId, org_id: shared }, routes);
    const b = await resolveTenant(env, { sub: dedicatedAdmin.userId, org_id: dedicated }, routes);

    expect(a).toMatchObject({ orgId: shared, userId: sharedAdmin.userId, role: "admin", tier: "shared", dbBinding: null });
    expect(b).toMatchObject({ orgId: dedicated, tier: "enterprise", dbBinding: DEDICATED_BINDING });
  });

  it("refuses a removed member's still-valid token on the next call", async () => {
    const orgId = await seedCompany("removal");
    const member = await seedMember(orgId, "member");
    const routes = routeLookup({});

    expect(await resolveTenant(env, { sub: member.userId, org_id: orgId }, routes)).not.toBeNull();
    await env.AUTH_DB.prepare("delete from member where userId = ?").bind(member.userId).run();
    expect(await resolveTenant(env, { sub: member.userId, org_id: orgId }, routes)).toBeNull();
  });

  it("takes admin rights away from a demoted admin on the next call", async () => {
    const orgId = await seedCompany("demotion");
    const admin = await seedMember(orgId, "admin");
    const routes = routeLookup({});

    const before = await resolveTenant(env, { sub: admin.userId, org_id: orgId }, routes);
    expect(before && isAdmin(before)).toBe(true);

    await env.AUTH_DB.prepare("update member set role = 'member' where userId = ?").bind(admin.userId).run();

    // Same token, same claims: only the database changed.
    const after = await resolveTenant(env, { sub: admin.userId, org_id: orgId }, routes);
    expect(after).not.toBeNull();
    expect(isAdmin(after!)).toBe(false);
  });

  it("refuses a token that names a company the user does not belong to", async () => {
    const mine = await seedCompany("mine");
    const theirs = await seedCompany("theirs");
    const me = await seedMember(mine, "admin");

    expect(await resolveTenant(env, { sub: me.userId, org_id: theirs }, routeLookup({}))).toBeNull();
  });

  it("does not let a user in two companies reach the other through the token", async () => {
    const first = await seedCompany("first");
    const second = await seedCompany("second");
    const person = await seedMember(first, "admin");
    await env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, 'member', ?)",
    )
      .bind(`member-${crypto.randomUUID()}`, second, person.userId, Date.now())
      .run();

    // One token, one company, with that company's own role.
    const inFirst = await resolveTenant(env, { sub: person.userId, org_id: first }, routeLookup({}));
    const inSecond = await resolveTenant(env, { sub: person.userId, org_id: second }, routeLookup({}));
    expect(inFirst).toMatchObject({ orgId: first, role: "admin" });
    expect(inSecond).toMatchObject({ orgId: second, role: "member" });
  });
});
