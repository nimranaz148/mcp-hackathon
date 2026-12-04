import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { QUESTIONS } from "../src/questions";
import { SHARED_ROUTE } from "../src/router";
import { resolveTenant } from "../src/tenant";

/**
 * These tests check the parts of step 5 that hold without a database: who a token
 * belongs to, that every fixed question is scoped to one company, and that the
 * /mcp endpoint still challenges an unauthenticated caller. The migrations and the
 * real answers are tested against the deployed Worker (see NOTES.md), because the
 * Workers runtime has no Postgres to talk to.
 */

/** No database in these tests, so every company is routed to the shared tier. */
const sharedRoute = async () => SHARED_ROUTE;

/** Inserts a user, a company and one membership row, and returns their ids. */
async function seedMember(role: string) {
  const userId = `user-${crypto.randomUUID()}`;
  const orgId = `org-${crypto.randomUUID()}`;
  const now = Date.now();

  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      'insert into "user" (id, name, email, emailVerified, createdAt, updatedAt) values (?, ?, ?, 0, ?, ?)',
    ).bind(userId, "Test User", `${userId}@example.com`, now, now),
    env.AUTH_DB.prepare(
      "insert into organization (id, name, slug, createdAt) values (?, ?, ?, ?)",
    ).bind(orgId, "Test Co", `test-${orgId}`, now),
    env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    ).bind(`member-${crypto.randomUUID()}`, orgId, userId, role, now),
  ]);

  return { userId, orgId };
}

describe("resolveTenant", () => {
  it("resolves the company from the token claim and the role from the member row", async () => {
    const { userId, orgId } = await seedMember("member");

    const tenant = await resolveTenant(env, { sub: userId, org_id: orgId }, sharedRoute);

    expect(tenant).not.toBeNull();
    expect(tenant?.orgId).toBe(orgId);
    expect(tenant?.role).toBe("member");
  });

  it("treats owners and admins as admins, and only `member` as a member", async () => {
    const owner = await seedMember("owner");
    const admin = await seedMember("admin");

    expect((await resolveTenant(env, { sub: owner.userId, org_id: owner.orgId }, sharedRoute))?.role).toBe("admin");
    expect((await resolveTenant(env, { sub: admin.userId, org_id: admin.orgId }, sharedRoute))?.role).toBe("admin");
  });

  it("returns null once the membership is gone, even though the token is valid", async () => {
    const { userId, orgId } = await seedMember("member");
    await env.AUTH_DB.prepare("delete from member where userId = ?").bind(userId).run();

    // This is what a 403 on /mcp is built from: the role is re-read every time.
    expect(await resolveTenant(env, { sub: userId, org_id: orgId }, sharedRoute)).toBeNull();
  });

  it("returns null for a token that names a company the user never joined", async () => {
    const { userId } = await seedMember("member");

    expect(await resolveTenant(env, { sub: userId, org_id: "org-someone-else" }, sharedRoute)).toBeNull();
  });

  it("returns null when the token has no subject", async () => {
    expect(await resolveTenant(env, {}, sharedRoute)).toBeNull();
  });
});

describe("the fixed business questions", () => {
  it("scopes every question to the caller's company", () => {
    for (const [name, question] of Object.entries(QUESTIONS)) {
      expect(question.sql, `${name} must filter by $1`).toContain("org_id = $1");
    }
  });

  it("never interpolates a value into SQL", () => {
    for (const [name, question] of Object.entries(QUESTIONS)) {
      // Template placeholders would mean a model or user value could reach the
      // statement as SQL. The only markers allowed are $1 and casts.
      expect(question.sql, `${name} must not contain a template placeholder`).not.toContain("${");
    }
  });

  it("has no question that reads another company's schema", () => {
    for (const question of Object.values(QUESTIONS)) {
      // Business questions read the normalized sales schema only; staging is the
      // job of compare_designs.
      expect(question.sql).not.toContain("staging.");
    }
  });
});

describe("the MCP endpoint", () => {
  it("answers an unauthenticated call with a 401 and a discovery challenge", async () => {
    const response = await exports.default.fetch("http://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(response.status).toBe(401);
    // The header is what makes Claude and ChatGPT start the OAuth flow.
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata");
  });
});
