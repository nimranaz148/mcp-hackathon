import { describe, expect, it } from "vitest";
import { connectionStringFor, routeFromRow, SHARED_ROUTE } from "../../src/router";

/** A fake Env with only the connection settings the router reads. */
function fakeEnv(extra: Record<string, unknown> = {}): Env {
  return {
    NEON_DATABASE_URL: "postgresql://shared",
    ...extra,
  } as unknown as Env;
}

describe("tenant router", () => {
  it("sends a shared company to the shared database", () => {
    expect(connectionStringFor(fakeEnv(), null)).toBe("postgresql://shared");
  });

  it("prefers the shared Hyperdrive binding when it exists", () => {
    const env = fakeEnv({ HYPERDRIVE: { connectionString: "postgresql://hyperdrive-shared" } });
    expect(connectionStringFor(env, null)).toBe("postgresql://hyperdrive-shared");
  });

  it("sends an enterprise company to its own database, never the shared one", () => {
    const env = fakeEnv({ HYPERDRIVE_ACME: { connectionString: "postgresql://acme" } });
    expect(connectionStringFor(env, "HYPERDRIVE_ACME")).toBe("postgresql://acme");
  });

  it("fails closed when a dedicated binding is missing, instead of falling back to shared", () => {
    expect(() => connectionStringFor(fakeEnv(), "HYPERDRIVE_ACME")).toThrow(/not configured/);
  });

  it("refuses a binding name that is not one of our Hyperdrive bindings", () => {
    const env = fakeEnv({ BETTER_AUTH_SECRET: { connectionString: "leak" } });
    expect(() => connectionStringFor(env, "BETTER_AUTH_SECRET")).toThrow(/must be named HYPERDRIVE_/);
  });

  it("treats a company with no directory row as shared", () => {
    expect(routeFromRow(undefined)).toEqual(SHARED_ROUTE);
    expect(routeFromRow({ tier: "shared", db_binding: null })).toEqual(SHARED_ROUTE);
  });

  it("reads an enterprise row, and refuses one without a binding", () => {
    expect(routeFromRow({ tier: "enterprise", db_binding: "HYPERDRIVE_ACME" })).toEqual({
      tier: "enterprise",
      dbBinding: "HYPERDRIVE_ACME",
    });
    expect(() => routeFromRow({ tier: "enterprise", db_binding: null })).toThrow();
  });
});
