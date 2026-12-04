/// <reference types="vite/client" />
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { tenantKey } from "../../src/tenant";
import { seedCompany } from "./fixtures";

/**
 * Every way across the line that can be tried without a Postgres database. The
 * attempts that need one (a query with its WHERE clause removed, a write for
 * another company) are in live.spec.ts. Every attempt here must FAIL to cross.
 */

const migrations = import.meta.glob("../../db/migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const sources = import.meta.glob("../../src/*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const FORBIDDEN_INPUTS = ["orgId", "org_id", "organizationId", "userId", "user_id", "tenantId", "tenant_id", "companyId", "company_id"];

/** The text of every `inputSchema: ...` block in a source file. */
function inputSchemas(source: string): string[] {
  return source
    .split("inputSchema:")
    .slice(1)
    .map((rest) => {
      const stops = [rest.indexOf("outputSchema:"), rest.indexOf("annotations:")].filter((i) => i >= 0);
      return rest.slice(0, stops.length ? Math.min(...stops) : rest.length);
    });
}

describe("no tool accepts a company or user id", () => {
  for (const [path, source] of Object.entries(sources)) {
    const file = path.split("/").pop()!;
    if (!source.includes("registerTool")) continue;

    it(`${file}: no input schema names a company or user`, () => {
      for (const schema of inputSchemas(source)) {
        for (const name of FORBIDDEN_INPUTS) {
          expect(schema, `${file} must not take ${name} as input`).not.toMatch(new RegExp(`\\b${name}\\s*:`));
        }
      }
    });
  }

  it("covers the company tools added in this step", () => {
    const file = Object.keys(sources).find((path) => path.endsWith("/company-tools.ts"));
    expect(file).toBeDefined();
    expect(inputSchemas(sources[file!]).length).toBeGreaterThanOrEqual(5);
  });
});

describe("every business table is under forced row-level security", () => {
  const all = Object.values(migrations).join("\n");

  // Tables created in the sales, staging and public (tenants) schemas.
  const created = [...all.matchAll(/create table if not exists\s+(sales|staging|public)\.(\w+)/gi)]
    .map((m) => `${m[1]}.${m[2]}`.toLowerCase())
    // Reference and Stripe-keyed tables with no business data, deliberately outside RLS (see migration 0016).
    .filter((name) => !["public.schema_migrations", "public.plans", "public.billing_links", "public.stripe_events"].includes(name));

  // The lists the RLS migrations loop over, normalised to schema.table.
  const forced = new Set(
    [...all.matchAll(/array\[([^\]]+)\]/g)].flatMap((m) =>
      [...m[1].matchAll(/'([a-z_.0-9]+)'/g)].map((x) => (x[1].includes(".") ? x[1] : `sales.${x[1]}`)),
    ),
  );

  // Later migrations force RLS with a direct `alter table ... force row level security`.
  const directForced = new Set(
    [...all.matchAll(/alter table\s+([\w.]+)\s+force row level security/gi)].map((m) => (m[1].includes(".") ? m[1] : `sales.${m[1]}`).toLowerCase()),
  );

  it("finds the tables", () => {
    expect(created.length).toBeGreaterThanOrEqual(11);
  });

  for (const table of created) {
    it(`${table} has a forced tenant policy`, () => {
      expect(forced.has(table) || directForced.has(table), `${table} has no forced row-level security in any migration`).toBe(true);
    });
  }
});

describe("company-scoped KV keys", () => {
  it("never let company B read company A's settings", async () => {
    const a = await seedCompany("kv-a");
    const b = await seedCompany("kv-b");

    await env.SETTINGS_KV.put(tenantKey({ orgId: a }, "settings"), JSON.stringify({ currency: "PKR" }));

    expect(await env.SETTINGS_KV.get(tenantKey({ orgId: b }, "settings"))).toBeNull();
    expect(await env.SETTINGS_KV.get(tenantKey({ orgId: a }, "settings"))).not.toBeNull();
  });

  it("cannot be forged by a part that smuggles in another company's prefix", () => {
    expect(() => tenantKey({ orgId: "attacker" }, "x:org:victim:settings")).toThrow();
  });
});
