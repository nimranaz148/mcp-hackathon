import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const MCP_URL = "http://example.com/mcp";

/** Sends one tools/call request to the Worker's /mcp endpoint. */
function callGreet(id: number, name: string) {
  return exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });
}

/** Reads a JSON-RPC reply, whether the server framed it as JSON or as SSE. */
async function readJsonRpc(response: Response) {
  expect(response.ok).toBe(true);
  const body = await response.text();
  const contentType = response.headers.get("content-type") ?? "";

  if (contentType.includes("text/event-stream")) {
    const dataLine = body.split("\n").find((line) => line.startsWith("data: "));
    expect(dataLine).toBeDefined();
    return JSON.parse((dataLine as string).slice("data: ".length));
  }

  return JSON.parse(body);
}

describe("stateless MCP server", () => {
  it("answers 20 concurrent greet calls with each caller's own name", async () => {
    // Zero-padded so one name is never a prefix of another (`caller-01` is not
    // inside `caller-10`), which keeps the leak check below exact.
    const names = Array.from({ length: 20 }, (_, index) => `caller-${String(index).padStart(2, "0")}`);

    // All 20 requests are in flight at the same time, so any state shared
    // between requests would mix the names up.
    const responses = await Promise.all(names.map((name, index) => callGreet(index + 1, name)));
    const replies = await Promise.all(responses.map(readJsonRpc));

    expect(replies).toHaveLength(20);

    replies.forEach((reply, index) => {
      const expectedName = names[index];
      expect(reply.id).toBe(index + 1);
      expect(reply.result.content[0].text).toContain(expectedName);

      // No reply may mention a name that belongs to another request.
      const otherNames = names.filter((name) => name !== expectedName);
      const leaked = otherNames.filter((name) => reply.result.content[0].text.includes(name));
      expect(leaked).toEqual([]);
    });
  });
});
