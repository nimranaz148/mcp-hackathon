import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const MCP_URL = "http://example.com/mcp";

/** Sends one JSON-RPC request to the Worker's /mcp endpoint. */
function rpc(id: number, method: string, params: Record<string, unknown> = {}) {
  return exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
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

/** Calls a method and returns the JSON-RPC reply. */
async function send(id: number, method: string, params: Record<string, unknown> = {}) {
  return readJsonRpc(await rpc(id, method, params));
}

/** Creates a note through the tool, the way a user would, and returns it. */
async function createNote(id: number, customer: string, text: string) {
  const reply = await send(id, "tools/call", {
    name: "create_note",
    arguments: { customer, text },
  });
  return reply.result.structuredContent.note as { id: string; customer: string };
}

describe("notes as resources", () => {
  it("lists a saved note at a note:// address, without its full text", async () => {
    const note = await createNote(100, "Multan Mills", "Wants credit terms of 30 days.");

    const listed = await send(101, "resources/list");
    const entry = listed.result.resources.find(
      (resource: { uri: string }) => resource.uri === `note://${note.id}`,
    );

    expect(entry).toBeDefined();
    expect(entry.mimeType).toBe("text/markdown");
    // The picker carries metadata, not the note body: the body arrives on read.
    expect(entry).not.toHaveProperty("text");
  });

  it("reads one note as markdown", async () => {
    const note = await createNote(110, "Quetta Foods", "Asked for the winter catalogue.");

    const read = await send(111, "resources/read", { uri: `note://${note.id}` });
    const contents = read.result.contents[0];

    expect(contents.uri).toBe(`note://${note.id}`);
    expect(contents.mimeType).toBe("text/markdown");
    expect(contents.text).toContain("# Quetta Foods");
    expect(contents.text).toContain("Asked for the winter catalogue.");
    expect(contents.text).toContain(note.id);
  });

  it("reports a deleted note as missing instead of returning an empty resource", async () => {
    const note = await createNote(120, "Sialkot Traders", "Will confirm the order tomorrow.");
    await send(121, "tools/call", { name: "delete_note", arguments: { id: note.id } });

    const read = await send(122, "resources/read", { uri: `note://${note.id}` });

    expect(read.error).toBeDefined();
    expect(read.error.message).toContain("No note has the id");
  });

  it("rejects a crafted URI before it reaches KV", async () => {
    // `note://../secret` must not read a key outside the notes prefix.
    const read = await send(130, "resources/read", { uri: "note://../secret" });

    expect(read.error).toBeDefined();
    expect(read.result).toBeUndefined();
  });
});

describe("the summarize_notes prompt", () => {
  it("is listed as one prompt with an optional customer argument", async () => {
    const listed = await send(200, "prompts/list");
    const prompt = listed.result.prompts.find(
      (entry: { name: string }) => entry.name === "summarize_notes",
    );

    expect(prompt).toBeDefined();
    expect(prompt.arguments).toHaveLength(1);
    expect(prompt.arguments[0].name).toBe("customer");
    expect(prompt.arguments[0].required).toBeFalsy();
  });

  it("builds a message that names the customer to summarize", async () => {
    const got = await send(210, "prompts/get", {
      name: "summarize_notes",
      arguments: { customer: "Karachi Foods" },
    });

    const text = got.result.messages[0].content.text as string;
    expect(text).toContain("Karachi Foods");
    expect(text).toContain("list_notes");
    // The prompt tells the model not to fill gaps with invented notes.
    expect(text).toContain("Do not invent");
  });

  it("works without the argument, for every customer", async () => {
    const got = await send(220, "prompts/get", { name: "summarize_notes" });

    const text = got.result.messages[0].content.text as string;
    expect(text).toContain("every customer");
    expect(text).toContain("list_notes");
  });
});
