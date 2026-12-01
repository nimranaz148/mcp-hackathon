import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { NOTE_ID_PATTERN, findNote, listNotes, noteUri } from "./notes-store";

/**
 * Notes as MCP resources.
 *
 * A resource is read-only data with a fixed address (a URI) that the host app or
 * the user attaches to a conversation. The model does not choose it the way it
 * chooses a tool: the person picks the note in the client's resource picker, and
 * the host reads it with `resources/read`. That is the right primitive for
 * "attach this account's notes to the chat", because the user decides what goes
 * into the context.
 *
 * The notes tools from step 02 stay registered, so the same data is reachable
 * all three ways: a tool call, a resource, and the prompt below.
 */

/** How many notes the resource list shows. Small, because it is a picker. */
const LIST_LIMIT = 100;

/** The markdown a host shows when one note is read. */
function renderNote(note: { id: string; customer: string; text: string; createdAt: string }): string {
  return `# ${note.customer}\n\n${note.text}\n\n---\nSaved ${note.createdAt} · id \`${note.id}\`\n`;
}

/**
 * Registers `note://{id}` and the list behind it.
 *
 * A template rather than one resource per note: notes are created and deleted
 * at run time, and the client asks `resources/list` for what exists right now.
 */
export function registerNoteResources(server: McpServer, scope: string): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      // `list` is what `resources/list` returns. Only metadata is sent here: the
      // host fetches a note's full text with `resources/read` when the user picks
      // it, so the picker stays small even with many notes.
      list: async () => {
        const notes = await listNotes(env, scope, { limit: LIST_LIMIT });

        return {
          resources: notes.map((note) => ({
            uri: noteUri(note.id),
            name: `${note.customer} — ${note.text.slice(0, 60)}`,
            title: note.customer,
            description: `Note saved ${note.createdAt.slice(0, 10)} about ${note.customer}.`,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "Account note",
      description:
        "One saved account note: the customer, what was said or agreed, and when it was saved.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const id = String(variables.id ?? "");

      // The URI is user input too: a host can ask for any address. The same
      // pattern the tools use keeps a crafted URI from reaching another KV key.
      if (!NOTE_ID_PATTERN.test(id)) {
        throw new Error(`"${id}" is not a note id (letters, digits and hyphens, up to 64).`);
      }

      const note = await findNote(env, scope, id);
      if (note === null) {
        // There is no `isError` on a read result, so a clear thrown error is how
        // the host is told the address is gone, usually because someone deleted
        // the note.
        throw new Error(`No note has the id "${id}". It may have been deleted; list the notes again.`);
      }

      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: renderNote(note) }],
      };
    },
  );
}
