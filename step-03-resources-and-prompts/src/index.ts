import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
// `cloudflare:workers` hands a tool this request's bindings, here the NOTES KV
// namespace. It is request-scoped, so the Worker still keeps nothing of its own
// between calls; see the memory note at the top of notes-store.ts.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { NOTE_ID_PATTERN, addNote, findNote, listNotes, removeNote, type Note } from "./notes-store";
import { registerNotePrompts } from "./prompts";
import { registerNoteResources } from "./resources";

/**
 * The shape of one note, shared by every tool's output schema.
 * `structuredContent` must match this, so a host (or a widget in step 9) can
 * read the note without parsing prose.
 */
const noteSchema = z.object({
  id: z.string().describe("Stable id of the note; use it with get_note and delete_note."),
  customer: z.string().describe("The customer the note is about."),
  text: z.string().describe("What was said or agreed."),
  createdAt: z.string().describe("When the note was saved, as an ISO 8601 timestamp."),
});

/** Human-readable one-line form of a note, used in text summaries. */
function summarise(note: Note): string {
  return `- ${note.id} · ${note.customer} (${note.createdAt.slice(0, 10)}) — ${note.text}`;
}

/**
 * Builds one MCP server for one request.
 *
 * `createMcpHandler` calls this factory on every request, so no caller's data
 * lives in module scope. The notes themselves are in KV, not in memory, for the
 * same reason: the next call may reach a different copy of this Worker.
 *
 * Every name, description and schema below is read by the model, not a person.
 * They are the interface: the model picks a tool from its description alone.
 *
 * Three primitives live on this server, and they differ in who is in charge:
 * the **model** picks a tool from its description, the **app or user** picks a
 * resource to attach, and the **user** picks a prompt to run.
 */
function createServer() {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "1.0.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List saved account notes, newest first, with their ids. Use this when the user asks what notes exist, what was noted about a customer, or what happened recently. Pass `customer` to narrow it to one customer. The result may be empty, which means no notes matched.",
      inputSchema: z.object({
        customer: z
          .string()
          .min(1)
          .max(80)
          .optional()
          .describe(
            "Only notes about this customer, matched case-insensitively against the customer name. Omit it to list every customer's notes.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("How many notes to return, newest first. Defaults to 20."),
      }),
      outputSchema: z.object({
        notes: z.array(noteSchema),
        count: z.number().describe("How many notes this reply contains."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ customer, limit }) => {
      const notes = await listNotes(env, { customer, limit: limit ?? 20 });

      const text =
        notes.length === 0
          ? customer === undefined
            ? "There are no notes yet. Use create_note to save the first one."
            : `There are no notes about "${customer}". Try list_notes without a customer filter, or save one with create_note.`
          : `${notes.length} note(s), newest first:\n${notes.map(summarise).join("\n")}`;

      return {
        content: [{ type: "text", text }],
        structuredContent: { notes, count: notes.length },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get one note",
      description:
        "Read one note in full by its id. Use it when the user names a specific note, or when a preview from list_notes is not enough. The id comes from list_notes or create_note.",
      inputSchema: z.object({
        id: z
          .string()
          .regex(NOTE_ID_PATTERN, "Note ids are 1-64 letters, digits or hyphens.")
          .describe("The id of the note, exactly as list_notes or create_note returned it."),
      }),
      outputSchema: z.object({ note: noteSchema }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await findNote(env, id);

      if (note === null) {
        // A recoverable error: it says what went wrong and what to do next, so
        // the model can call list_notes and retry instead of giving up.
        return {
          content: [
            {
              type: "text",
              text: `No note has the id "${id}". Nothing was changed. Call list_notes to see the ids that exist.`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [{ type: "text", text: `${note.customer} (${note.createdAt}):\n${note.text}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Save a new note about a customer, for example \"called Ali at Karachi Foods, wants a price list on Friday\". Use this whenever the user reports something worth remembering later. Each call adds a new note and never edits an existing one; there is no edit tool in this step.",
      inputSchema: z.object({
        customer: z
          .string()
          .min(1)
          .max(80)
          .describe(
            "The customer the note is about, as the user said it, for example \"Karachi Foods\".",
          ),
        text: z
          .string()
          .min(1)
          .max(500)
          .describe(
            "What happened or what was agreed, in the user's own words. Keep the names and dates that matter.",
          ),
      }),
      outputSchema: z.object({ note: noteSchema }),
      // Saving changes data, but is neither read-only nor destructive: it adds a
      // note and leaves everything else alone.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customer, text }) => {
      const note = await addNote(env, { customer, text });

      // The set of resources just changed, so tell clients that keep an open
      // subscriptions/listen stream. A picker opened afterwards lists the note
      // anyway; this only spares an already-open one from showing stale data.
      announceNoteChange();

      return {
        content: [
          {
            type: "text",
            text: `Saved note ${note.id} for ${note.customer}.`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one note by its id. Use it only when the user clearly asks to remove a specific note; when the request is ambiguous, call list_notes or get_note first and let the user pick the id. Deleting a note cannot be undone.",
      inputSchema: z.object({
        id: z
          .string()
          .regex(NOTE_ID_PATTERN, "Note ids are 1-64 letters, digits or hyphens.")
          .describe("The id of the note to delete, exactly as list_notes returned it."),
      }),
      outputSchema: z.object({ deleted: noteSchema }),
      // destructiveHint lets the host warn the user, or ask for confirmation,
      // before this call runs (step 16 adds the confirmation itself).
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const deleted = await removeNote(env, id);

      if (deleted === null) {
        return {
          content: [
            {
              type: "text",
              text: `No note has the id "${id}", so nothing was deleted. Call list_notes to see the ids that exist.`,
            },
          ],
          isError: true,
        };
      }

      announceNoteChange();

      return {
        content: [
          { type: "text", text: `Deleted note ${deleted.id} (${deleted.customer}).` },
        ],
        structuredContent: { deleted },
      };
    },
  );

  // Same data, other two primitives: each note is a resource, and one prompt
  // wraps the "summarize my notes" request people would otherwise retype.
  registerNoteResources(server);
  registerNotePrompts(server);

  return server;
}

// The handler is created once when the Worker starts; only the MCP server inside
// it is per request.
const handler = createMcpHandler(createServer, { route: "/mcp" });

/**
 * Publishes `notifications/resources/list_changed` on the handler's event bus.
 *
 * Only clients with an open `subscriptions/listen` stream on *this* Worker
 * receive it, and the default bus keeps that list in memory, so a notification
 * sent from one copy of the Worker does not reach a stream held open by another.
 * That is fine here: a client that opens the resource picker asks
 * `resources/list` and sees the current notes, notification or not. A
 * multi-process fan-out is a later step's problem, not a correctness one today.
 *
 * The handler is defined below this function, but a request can only arrive once
 * the module has finished loading, so `handler` always exists by the time this
 * runs.
 */
function announceNoteChange(): void {
  handler.notify.resourcesChanged();
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
