import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { currentRole } from "../src/authority";
import { seedCompany, seedMember } from "./tenancy/fixtures";

/**
 * Authority at run time (AGENTS.md). A report Workflow can wait days for an approval, so it
 * asks the database NOW (the same `currentRole` it calls) before the actions that matter.
 * Each test changes membership AFTER the work started and checks the next look sees it.
 */
describe("a report re-checks people at run time", () => {
  it("sees a current member and a current admin", async () => {
    const orgId = await seedCompany("wf-ok");
    const m = await seedMember(orgId, "member");
    const a = await seedMember(orgId, "admin");
    expect(await currentRole(env, orgId, m.userId)).toBe("member");
    expect(await currentRole(env, orgId, a.userId)).toBe("admin");
  });

  it("refuses the starter once they are removed while the report runs", async () => {
    const orgId = await seedCompany("wf-removed");
    const starter = await seedMember(orgId, "member");
    expect(await currentRole(env, orgId, starter.userId)).toBe("member");

    await env.AUTH_DB.prepare("delete from member where userId = ?").bind(starter.userId).run();

    expect(await currentRole(env, orgId, starter.userId)).toBeNull();
  });

  it("stops an approver who was demoted while the report waited for approval", async () => {
    const orgId = await seedCompany("wf-demoted");
    const approver = await seedMember(orgId, "admin");
    expect(await currentRole(env, orgId, approver.userId)).toBe("admin");

    await env.AUTH_DB.prepare("update member set role = 'member' where userId = ?").bind(approver.userId).run();

    expect(await currentRole(env, orgId, approver.userId)).not.toBe("admin");
  });

  it("gives an unknown role no access instead of treating it as admin", async () => {
    const orgId = await seedCompany("wf-unknown");
    const v = await seedMember(orgId, "viewer");
    expect(await currentRole(env, orgId, v.userId)).toBeNull();
  });

  it("never lets an admin of company A approve in company B", async () => {
    const a = await seedCompany("wf-a");
    const b = await seedCompany("wf-b");
    const admin = await seedMember(a, "admin");
    expect(await currentRole(env, b, admin.userId)).toBeNull();
  });
});