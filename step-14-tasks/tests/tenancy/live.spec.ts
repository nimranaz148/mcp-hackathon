import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import { DEDICATED_BINDING } from "./fixtures";

/**
 * The live cross-tenant suite: two companies, one on the shared database and one
 * on a dedicated database, against real Postgres.
 *
 * It only runs when both connection strings are set, and it must use the
 * CONNECTOR role (the one the Worker uses), because the owner role skips
 * row-level security:
 *
 *   NEON_DATABASE_URL          the shared database, as the connector role
 *   TENANCY_TEST_DEDICATED_URL the dedicated test database, as the connector role
 *
 * Put them in .dev.vars. Without them the suite is skipped, and says so.
 */

const sharedUrl = env.NEON_DATABASE_URL as string | undefined;
const dedicatedUrl = (env as unknown as Record<string, string | undefined>).TENANCY_TEST_DEDICATED_URL;
const live = Boolean(sharedUrl && dedicatedUrl);

// The dedicated database is reached the way production reaches it: through a
// binding named in the tenant's route.
const testEnv = {
  ...env,
  NEON_DATABASE_URL: sharedUrl,
  [DEDICATED_BINDING]: { connectionString: dedicatedUrl },
} as unknown as Env;

const shared = (orgId: string) => ({ orgId, dbBinding: null });
const dedicated = (orgId: string) => ({ orgId, dbBinding: DEDICATED_BINDING });

type Row = Record<string, unknown>;

/** Inserts one category for a company, as that company. */
async function plant(tenant: { orgId: string; dbBinding: string | null }, id: string) {
  await forTenant(testEnv, tenant, (tx) => [
    tx.query("insert into sales.categories (org_id, category_id, name, manager) values ($1, $2, 'Secret', 'Nobody')", [
      tenant.orgId,
      id,
    ]),
  ]);
}

async function remove(tenant: { orgId: string; dbBinding: string | null }) {
  await forTenant(testEnv, tenant, (tx) => [tx.query("delete from sales.categories where org_id = $1", [tenant.orgId])]);
}

describe.skipIf(!live)("live cross-tenant suite", () => {
  const a = `live-a-${crypto.randomUUID()}`;
  const b = `live-b-${crypto.randomUUID()}`;
  const d = `live-d-${crypto.randomUUID()}`;

  it("runs as a role that cannot skip row-level security", async () => {
    const [[role]] = await forTenant<Row[][]>(testEnv, shared(a), (tx) => [
      tx.query("select rolbypassrls, rolsuper from pg_roles where rolname = current_user"),
    ]);
    expect(role.rolbypassrls, "connect as the connector role, not the owner").toBe(false);
    expect(role.rolsuper).toBe(false);
  });

  it("hides company A's rows from company B even with the WHERE clause removed", async () => {
    await plant(shared(a), "cat-a");
    try {
      // The classic bug: a tool that forgot its company filter.
      const [rows] = await forTenant<Row[][]>(testEnv, shared(b), (tx) => [
        tx.query("select org_id, category_id from sales.categories"),
      ]);
      expect(rows.filter((r) => r.org_id === a)).toEqual([]);

      // And a guessed id, asked for directly.
      const [guessed] = await forTenant<Row[][]>(testEnv, shared(b), (tx) => [
        tx.query("select * from sales.categories where category_id = 'cat-a'"),
      ]);
      expect(guessed).toEqual([]);
    } finally {
      await remove(shared(a));
    }
  });

  it("returns no rows at all when no company is set (fails closed)", async () => {
    await plant(shared(a), "cat-a");
    try {
      const { neon } = await import("@neondatabase/serverless");
      const sql = neon(sharedUrl!);
      const rows = await sql.query("select * from sales.categories");
      expect(rows).toEqual([]);
    } finally {
      await remove(shared(a));
    }
  });

  it("refuses to write a row for another company", async () => {
    await expect(
      forTenant(testEnv, shared(b), (tx) => [
        tx.query("insert into sales.categories (org_id, category_id, name, manager) values ($1, 'cat-x', 'Planted', 'Nobody')", [a]),
      ]),
    ).rejects.toThrow();
  });

  it("keeps a dedicated company's rows out of the shared database", async () => {
    await plant(dedicated(d), "cat-d");
    try {
      const [inDedicated] = await forTenant<Row[][]>(testEnv, dedicated(d), (tx) => [
        tx.query("select category_id from sales.categories where org_id = $1", [d]),
      ]);
      expect(inDedicated).toHaveLength(1);

      // Even asking as the same company id, the shared database has nothing.
      const [inShared] = await forTenant<Row[][]>(testEnv, shared(d), (tx) => [
        tx.query("select category_id from sales.categories where org_id = $1", [d]),
      ]);
      expect(inShared).toEqual([]);
    } finally {
      await remove(dedicated(d));
    }
  });
});

describe.skipIf(live)("live cross-tenant suite (skipped)", () => {
  it("needs NEON_DATABASE_URL and TENANCY_TEST_DEDICATED_URL, both as the connector role", () => {
    expect(live).toBe(false);
  });
});
