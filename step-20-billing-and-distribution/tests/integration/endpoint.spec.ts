import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

/**
 * Integration tests: call the Worker the way a client does, over HTTP and MCP, with no
 * mocks of our own code. They need no database: they check what an unauthenticated
 * caller can and cannot do. The two-user data isolation tests are tests/tenancy/ (and
 * live.spec.ts, which needs Neon).
 */

const call = (body: unknown, headers: Record<string, string> = {}) =>
  exports.default.fetch("http://example.com/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });

describe("/mcp without a token", () => {
  it("answers tools/list with 401 and the discovery challenge", async () => {
    const response = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("refuses a tool call the same way, whatever the tool", async () => {
    for (const name of ["list_orders", "remove_member", "approve_report"]) {
      const response = await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: {} } });
      expect(response.status, name).toBe(401);
    }
  });

  it("refuses a malformed bearer token", async () => {
    const response = await call({ jsonrpc: "2.0", id: 3, method: "tools/list" }, { authorization: "Bearer not-a-jwt" });
    expect(response.status).toBe(401);
  });

  it("does not leak the server's internals in the error body", async () => {
    const response = await call({ jsonrpc: "2.0", id: 4, method: "tools/list" });
    const text = await response.text();
    expect(text).not.toMatch(/postgres|neon\.tech|BETTER_AUTH_SECRET|stack|at \w+ \(/i);
  });
});

describe("other routes", () => {
  it("gives a person opening the URL a short explanation, not an error", async () => {
    const response = await exports.default.fetch("http://example.com/");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("/mcp");
  });

  it("returns 404 for anything else", async () => {
    expect((await exports.default.fetch("http://example.com/admin")).status).toBe(404);
    expect((await exports.default.fetch("http://example.com/.env")).status).toBe(404);
  });
});