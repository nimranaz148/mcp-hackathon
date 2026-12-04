import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";

/**
 * Two companies against real Postgres, as the CONNECTOR role (the owner role skips
 * row-level security). Needs NEON_DATABASE_URL with the 0001 migration applied; skipped,
 * with a clear message, without it.
 */
const live = Boolean(env.NEON_DATABASE_URL);
const testEnv = env as unknown as Env;

describe.skipIf(!live)("live cross-tenant suite", () => {
  const a = { orgId: `inv-a-${crypto.randomUUID()}` };
  const b = { orgId: `inv-b-${crypto.randomUUID()}` };

  const plant = (t: { orgId: string }) =>
    forTenant(testEnv, t, (tx) => [
      tx.query("insert into inventory.categories (org_id, category_id, name) values ($1, 'cat', 'Secret')", [t.orgId]),
      tx.query("insert into inventory.suppliers (org_id, supplier_id, name, email, lead_time_days) values ($1, 'sup', 'Secret supplier', 'x@example.com', 3)", [t.orgId]),
    ]);
  const clean = (t: { orgId: string }) =>
    forTenant(testEnv, t, (tx) => [tx.query("delete from inventory.suppliers where org_id = $1", [t.orgId]), tx.query("delete from inventory.categories where org_id = $1", [t.orgId])]);

  it("runs as a role that cannot skip row-level security", async () => {
    const [[role]] = await forTenant<{ rolbypassrls: boolean; rolsuper: boolean }[][]>(testEnv, a, (tx) => [
      tx.query("select rolbypassrls, rolsuper from pg_roles where rolname = current_user"),
    ]);
    expect(role.rolbypassrls, "connect as the connector role, not the owner").toBe(false);
    expect(role.rolsuper).toBe(false);
  });

  it("hides company A's rows from company B even with the WHERE clause removed", async () => {
    await plant(a);
    try {
      const [rows] = await forTenant<{ org_id: string }[][]>(testEnv, b, (tx) => [tx.query("select org_id from inventory.suppliers")]);
      expect(rows.filter((r) => r.org_id === a.orgId)).toEqual([]);
    } finally {
      await clean(a);
    }
  });

  it("returns nothing when no company is set, and refuses a write for another company", async () => {
    await plant(a);
    try {
      const { neon } = await import("@neondatabase/serverless");
      expect(await neon(env.NEON_DATABASE_URL).query("select * from inventory.suppliers")).toEqual([]);
      await expect(
        forTenant(testEnv, b, (tx) => [tx.query("insert into inventory.categories (org_id, category_id, name) values ($1, 'x', 'Planted')", [a.orgId])]),
      ).rejects.toThrow();
    } finally {
      await clean(a);
    }
  });

  it("will not let the audit log be edited or deleted", async () => {
    await expect(forTenant(testEnv, a, (tx) => [tx.query("delete from inventory.audit_log where org_id = $1", [a.orgId])])).rejects.toThrow();
  });
});

describe.skipIf(live)("live cross-tenant suite (skipped)", () => {
  it("needs NEON_DATABASE_URL as the connector role, with migration 0001 applied", () => {
    expect(live).toBe(false);
  });
});