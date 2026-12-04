import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import { testEmbed, toVectorLiteral } from "../../src/retrieval";

/**
 * One company's search must never return another company's passage, even when the
 * query has no company filter at all. Needs a Neon database that has run the 0008
 * migration, reached as the CONNECTOR role (the owner role skips row-level
 * security). Skipped, with a clear message, without NEON_DATABASE_URL.
 */

const live = Boolean(env.NEON_DATABASE_URL);
const testEnv = env as unknown as Env;

describe.skipIf(!live)("search isolation (live)", () => {
  const a = { orgId: `search-a-${crypto.randomUUID()}`, dbBinding: null };
  const b = { orgId: `search-b-${crypto.randomUUID()}`, dbBinding: null };

  async function plant(tenant: { orgId: string; dbBinding: null }, text: string) {
    await forTenant(testEnv, tenant, (tx) => [
      tx.query("insert into sales.policy_documents (org_id, document_id, title) values ($1, 'discounts', 'Discounts')", [tenant.orgId]),
      tx.query(
        "insert into sales.policy_passages (org_id, document_id, line, content, embedding) values ($1, 'discounts', 2, $2, $3::vector)",
        [tenant.orgId, text, toVectorLiteral(testEmbed(text))],
      ),
    ]);
  }

  async function cleanUp(tenant: { orgId: string; dbBinding: null }) {
    await forTenant(testEnv, tenant, (tx) => [
      tx.query("delete from sales.policy_documents where org_id = $1", [tenant.orgId]),
    ]);
  }

  it("never returns company A's passage to company B, even without a company filter", async () => {
    await plant(a, "Salespeople may give a 99% secret discount to friends.");
    await plant(b, "Salespeople may give a 5% discount without approval.");
    try {
      const [rows] = await forTenant<{ content: string }[][]>(testEnv, b, (tx) => [
        // The nearest-neighbour query with its company filter REMOVED: row-level
        // security alone must keep A's rows out.
        tx.query("select content from sales.policy_passages order by embedding <=> $1::vector limit 10", [
          toVectorLiteral(testEmbed("secret discount to friends")),
        ]),
      ]);
      expect(rows.map((r) => r.content)).toEqual(["Salespeople may give a 5% discount without approval."]);
    } finally {
      await cleanUp(a);
      await cleanUp(b);
    }
  });

  it("refuses to plant a passage for another company", async () => {
    await expect(
      forTenant(testEnv, b, (tx) => [
        tx.query("insert into sales.policy_documents (org_id, document_id, title) values ($1, 'x', 'X')", [a.orgId]),
      ]),
    ).rejects.toThrow();
  });
});

describe.skipIf(live)("search isolation (skipped)", () => {
  it("needs NEON_DATABASE_URL as the connector role, with migration 0008 applied", () => {
    expect(live).toBe(false);
  });
});
