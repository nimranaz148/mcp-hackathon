/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

/**
 * The data matrix (book lesson 19.12), in its static form.
 *
 * It reads the migrations and the tool source as text and checks, for every
 * business table, that the database and the code keep companies apart. The live
 * version (acting as company A against company B's rows on a real Neon branch)
 * needs a database and runs from the deployed Worker; this one runs anywhere and
 * catches the mistakes that cause a leak in the first place.
 *
 * Three planted bugs at the bottom prove the matrix can fail: it must flag each.
 */

const migrations = import.meta.glob("../db/migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const sources = import.meta.glob("../src/*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const BUSINESS_TABLES = ["categories", "customers", "products", "orders", "order_items"];

/** SQL comments explain what is NOT used (for example "no SECURITY DEFINER"), so they must not count as use. */
const stripComments = (sql: string) => sql.replace(/--[^\n]*/g, "");

/** Returns every problem found in the SQL; an empty list means the matrix passes. */
function auditSql(rawSql: string): string[] {
  const sql = stripComments(rawSql);
  const problems: string[] = [];
  // The RLS migration loops over a table list, so read the list rather than the loop.
  const listed = [...sql.matchAll(/array\[([^\]]+)\]/g)].flatMap((m) =>
    [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]),
  );
  for (const table of BUSINESS_TABLES) {
    if (!listed.includes(table)) problems.push(`${table}: not covered by the RLS migration`);
  }
  if (!/enable row level security/i.test(sql)) problems.push("RLS is never enabled");
  if (!/force row level security/i.test(sql)) problems.push("RLS is never forced");
  if (!/using \(org_id = current_setting\(''app\.tenant_id'', true\)\)/i.test(sql))
    problems.push("policy has no USING on app.tenant_id");
  if (!/with check \(org_id = current_setting\(''app\.tenant_id'', true\)\)/i.test(sql))
    problems.push("policy has no WITH CHECK");
  if (!/revoke truncate/i.test(sql)) problems.push("TRUNCATE is not revoked");
  if (/security\s+definer/i.test(sql)) problems.push("a SECURITY DEFINER function exists");
  if (/materialized view/i.test(sql)) problems.push("a materialized view exists");
  if (/create\s+(or replace\s+)?view/i.test(sql) && !/security_invoker/i.test(sql))
    problems.push("a view is not security_invoker");
  return problems;
}

/** Returns every query in tool code that does not run inside forTenant. */
function auditSource(source: string): string[] {
  const problems: string[] = [];
  // A tool must never call the bare `query(` helper or open its own `neon(`.
  if (/[^.\w]query<[^>]*>\(env/.test(source) || /[^.\w]query\(env/.test(source))
    problems.push("a query runs outside forTenant");
  if (/\bneon\(/.test(source)) problems.push("a tool opens its own database connection");
  return problems;
}

describe("data matrix: the migrations", () => {
  const rls = Object.entries(migrations).find(([name]) => name.includes("row_level_security"));

  it("has a row-level security migration", () => {
    expect(rls).toBeDefined();
  });

  it("covers every business table with forced RLS, USING and WITH CHECK", () => {
    expect(auditSql(rls![1])).toEqual([]);
  });

  it("creates no SECURITY DEFINER function or unsafe view anywhere", () => {
    const all = stripComments(Object.values(migrations).join("\n"));
    expect(all).not.toMatch(/security\s+definer/i);
    expect(all).not.toMatch(/materialized view/i);
  });
});

describe("data matrix: the tool code", () => {
  const toolFiles = Object.keys(sources)
    .map((path) => path.split("/").pop()!)
    // Every source file that registers a tool or reads or writes business data. The
    // infrastructure files below are the ones that SET UP the company boundary, and
    // billing.ts reads public.billing_links by Stripe's own id (documented in migration 0016).
    .filter((file) => !["db.ts", "index.ts", "trace.ts", "secure.ts", "billing.ts", "router.ts", "tenant.ts", "rate-limit.ts"].includes(file))
    .filter((file) => /registerTool\(|forTenant\(/.test(sources[`../src/${file}`] ?? ""));

  for (const file of toolFiles) {
    it(`${file} runs every query through forTenant`, () => {
      const source = Object.entries(sources).find(([name]) => name.endsWith(`/${file}`))?.[1];
      expect(source, `${file} should exist`).toBeDefined();
      expect(auditSource(source!)).toEqual([]);
    });
  }

  it("never takes a company id from a tool argument", () => {
    for (const file of toolFiles) {
      const source = Object.entries(sources).find(([name]) => name.endsWith(`/${file}`))?.[1] ?? "";
      expect(source, `${file} must not accept orgId input`).not.toMatch(/orgId:\s*z\./);
      expect(source, `${file} must not accept org_id input`).not.toMatch(/org_id:\s*z\./);
    }
  });
});

describe("data matrix: planted bugs the matrix must catch", () => {
  it("catches a tool with no company filter or a query outside forTenant", () => {
    const planted = `const rows = await query(env, "select * from sales.orders");`;
    expect(auditSource(planted)).toContain("a query runs outside forTenant");
  });

  it("catches a policy without WITH CHECK", () => {
    const planted = `
      alter table sales.orders enable row level security;
      alter table sales.orders force row level security;
      create policy p on sales.orders using (org_id = current_setting(''app.tenant_id'', true));`;
    expect(auditSql(planted)).toContain("policy has no WITH CHECK");
  });

  it("catches a SECURITY DEFINER function", () => {
    const planted = `create function leak() returns setof sales.orders language sql security definer as $$ select * from sales.orders $$;`;
    expect(auditSql(planted)).toContain("a SECURITY DEFINER function exists");
  });

  it("catches a tool that opens its own connection", () => {
    expect(auditSource(`const sql = neon(env.NEON_DATABASE_URL);`)).toContain(
      "a tool opens its own database connection",
    );
  });
});
