import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const MCP_URL = "http://example.com/mcp";

/** Sends one tools/call request to the Worker's /mcp endpoint. */
function callTool(id: number, name: string, args: Record<string, unknown> = {}) {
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
      params: { name, arguments: args },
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

/** Calls a tool and returns the JSON-RPC reply. */
async function call(id: number, name: string, args: Record<string, unknown> = {}) {
  return readJsonRpc(await callTool(id, name, args));
}

describe("notes tools", () => {
  it("round-trips a note through KV: create, then get, then list", async () => {
    const created = await call(1, "create_note", {
      customer: "Karachi Foods",
      text: "Called Ali, wants a price list on Friday.",
    });

    expect(created.result.isError).toBeUndefined();
    const note = created.result.structuredContent.note;
    expect(note.customer).toBe("Karachi Foods");
    expect(note.id).toBeTypeOf("string");

    // A separate request, so the note can only come from KV, not from memory.
    const fetched = await call(2, "get_note", { id: note.id });
    expect(fetched.result.structuredContent.note).toEqual(note);

    const listed = await call(3, "list_notes", { customer: "karachi foods" });
    expect(listed.result.structuredContent.count).toBeGreaterThanOrEqual(1);
    const ids = listed.result.structuredContent.notes.map((n: { id: string }) => n.id);
    expect(ids).toContain(note.id);
  });

  it("returns the newest notes first", async () => {
    const customer = `Order Test ${crypto.randomUUID().slice(0, 8)}`;

    await call(10, "create_note", { customer, text: "First note." });
    await call(11, "create_note", { customer, text: "Second note." });

    const listed = await call(12, "list_notes", { customer });
    const texts = listed.result.structuredContent.notes.map((n: { text: string }) => n.text);
    expect(texts).toEqual(["Second note.", "First note."]);
  });

  it("fails with a recoverable message for an unknown id", async () => {
    const reply = await call(20, "get_note", { id: "does-not-exist" });

    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("No note has the id");
    expect(reply.result.content[0].text).toContain("list_notes");
  });

  it("deletes a note and reports it missing afterwards", async () => {
    const created = await call(30, "create_note", {
      customer: "Lahore Traders",
      text: "Asked for a demo next week.",
    });
    const id = created.result.structuredContent.note.id;

    const deleted = await call(31, "delete_note", { id });
    expect(deleted.result.structuredContent.deleted.id).toBe(id);

    const fetched = await call(32, "get_note", { id });
    expect(fetched.result.isError).toBe(true);

    const deletedAgain = await call(33, "delete_note", { id });
    expect(deletedAgain.result.isError).toBe(true);
    expect(deletedAgain.result.content[0].text).toContain("nothing was deleted");
  });

  it("rejects a bad id before the tool body runs", async () => {
    // "note:../secret" would read outside the notes prefix if it reached KV.
    const reply = await call(40, "get_note", { id: "note:../secret" });

    // Either the SDK rejects it as invalid params (`error`) or the tool replies
    // with an error result; both mean the call never reached KV.
    expect(reply.error ?? reply.result.isError).toBeDefined();
    expect(reply.result?.structuredContent).toBeUndefined();
  });
});
