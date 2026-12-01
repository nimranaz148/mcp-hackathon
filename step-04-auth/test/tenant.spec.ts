import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addNote, listNotes } from "../src/notes-store";
import { orgPrefix, resolveTenant } from "../src/tenant";

/**
 * These tests check the parts of step 4 that are pure server logic: who a token
 * belongs to, what their role is, and that two users' notes never mix. The full
 * OAuth round trip is tested against the deployed Worker (see NOTES.md).
 */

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

    const tenant = await resolveTenant(env, { sub: userId, org_id: orgId });

    expect(tenant).not.toBeNull();
    expect(tenant?.orgId).toBe(orgId);
    expect(tenant?.role).toBe("member");
  });

  it("treats owners and admins as admins, and only `member` as a member", async () => {
    const owner = await seedMember("owner");
    const admin = await seedMember("admin");

    expect((await resolveTenant(env, { sub: owner.userId, org_id: owner.orgId }))?.role).toBe("admin");
    expect((await resolveTenant(env, { sub: admin.userId, org_id: admin.orgId }))?.role).toBe("admin");
  });

  it("returns null once the membership is gone, even though the token is valid", async () => {
    const { userId, orgId } = await seedMember("member");
    await env.AUTH_DB.prepare("delete from member where userId = ?").bind(userId).run();

    // This is what a 403 on /mcp is built from: the role is re-read every time.
    expect(await resolveTenant(env, { sub: userId, org_id: orgId })).toBeNull();
  });

  it("returns null for a token that names a company the user never joined", async () => {
    const { userId } = await seedMember("member");

    expect(await resolveTenant(env, { sub: userId, org_id: "org-someone-else" })).toBeNull();
  });

  it("returns null when the token has no subject", async () => {
    expect(await resolveTenant(env, {})).toBeNull();
  });
});

describe("per-user note scoping", () => {
  it("keeps one user's notes out of another user's list", async () => {
    const one = orgPrefix({ userId: "u1", orgId: "o1", role: "member" });
    const two = orgPrefix({ userId: "u2", orgId: "o1", role: "member" });

    await addNote(env, one, { customer: "Karachi Foods", text: "Private to user one." });

    const other = await listNotes(env, two, { limit: 20 });
    expect(other.map((note) => note.text)).not.toContain("Private to user one.");
  });

  it("includes the company and the user in every key prefix", async () => {
    expect(orgPrefix({ userId: "u1", orgId: "o1", role: "member" })).toBe("org:o1:user:u1:");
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
