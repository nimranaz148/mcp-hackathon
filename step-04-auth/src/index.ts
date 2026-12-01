import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
// `cloudflare:workers` hands a tool this request's bindings, here the NOTES KV
// namespace. It is request-scoped, so the Worker still keeps nothing of its own
// between calls; see the memory note at the top of notes-store.ts.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createAuth, type Auth } from "./auth";
import { NOTE_ID_PATTERN, addNote, findNote, listNotes, removeNote, type Note } from "./notes-store";
import { handleConsent, handleSignIn, renderConsentPage, renderSignInPage } from "./pages";
import { registerNotePrompts } from "./prompts";
import { registerNoteResources } from "./resources";
import { isAdmin, orgPrefix, resolveTenant, type Tenant } from "./tenant";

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
 * What `createMcpHandler` passes the factory on every request. The wrapper below
 * puts the resolved tenant in `authInfo.extra`, so the tools never touch the raw
 * token and never take a company id from their arguments.
 */
type RequestContext = {
  authInfo?: { extra?: Record<string, unknown> };
};

/**
 * Builds one MCP server for one request, for one signed-in caller.
 *
 * `createMcpHandler` calls this factory on every request, so no caller's data
 * lives in module scope. The notes themselves are in KV, not in memory, for the
 * same reason: the next call may reach a different copy of this Worker.
 *
 * Every name, description and schema below is read by the model, not a person.
 * They are the interface: the model picks a tool from its description alone.
 */
function createServer(ctx: RequestContext) {
  const tenant = ctx.authInfo?.extra?.tenant as Tenant | undefined;

  // The /mcp wrapper refuses a request without a tenant, so this can only mean
  // a wiring mistake. Failing loudly beats serving tools with no company.
  if (tenant === undefined) {
    throw new Error("No tenant was resolved for this request.");
  }

  // Every key this request may touch lives under this prefix, so one user's
  // tools can never read another user's notes, in this company or any other.
  const scope = orgPrefix(tenant);

  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "1.0.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List saved account notes, newest first, with their ids. Use this when the user asks what notes exist, what was noted about a customer, or what happened recently. Pass `customer` to narrow it to one customer. The result may be empty, which means no notes matched. Only the signed-in user's own notes are returned.",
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
      const notes = await listNotes(env, scope, { customer, limit: limit ?? 20 });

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
      const note = await findNote(env, scope, id);

      if (note === null) {
        // A recoverable error: it says what went wrong and what to do next, so
        // the model can call list_notes and retry instead of giving up. A note
        // that belongs to someone else looks exactly like a note that does not
        // exist, which is deliberate: the reply must not confirm that another
        // user's note id is real.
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
      const note = await addNote(env, scope, { customer, text });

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
      const deleted = await removeNote(env, scope, id);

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

  // New in step 4: the first admin-only tool. The role is not a token claim: it
  // is read from the member row on this request, so a demotion takes effect on
  // the next call, and a member gets a clear refusal rather than a silent empty
  // list.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company, with their role and when they joined. Admin only: use it when someone asks who is on the team or who can approve things. A member calling it gets a permission error.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            userId: z.string().describe("The member's user id."),
            name: z.string().describe("The member's display name."),
            email: z.string().describe("The member's email address."),
            role: z.string().describe("Their role in the company: admin or member."),
            joinedAt: z.string().describe("When they joined, as an ISO 8601 timestamp."),
          }),
        ),
        count: z.number().describe("How many members the company has."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      if (!isAdmin(tenant)) {
        return {
          content: [
            {
              type: "text",
              text: "Only company admins can list company members. You are a member of this company; ask an admin to do it.",
            },
          ],
          isError: true,
        };
      }

      const { results } = await env.AUTH_DB.prepare(
        'select m.userId as userId, m.role as role, m.createdAt as joinedAt, u.name as name, u.email as email from member m join "user" u on u.id = m.userId where m.organizationId = ? order by m.createdAt asc limit 100',
      )
        .bind(tenant.orgId)
        .all<{ userId: string; role: string; joinedAt: number; name: string; email: string }>();

      const members = results.map((row) => ({
        userId: row.userId,
        name: row.name,
        email: row.email,
        role: row.role,
        joinedAt: new Date(row.joinedAt).toISOString(),
      }));

      return {
        content: [
          {
            type: "text",
            text: `${members.length} member(s):\n${members
              .map((member) => `- ${member.name} <${member.email}> · ${member.role}`)
              .join("\n")}`,
          },
        ],
        structuredContent: { members, count: members.length },
      };
    },
  );

  // Same data, other two primitives: each note is a resource, and one prompt
  // wraps the "summarize my notes" request people would otherwise retype.
  registerNoteResources(server, scope);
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
 * `resources/list` and sees the current notes, notification or not.
 */
function announceNoteChange(): void {
  handler.notify.resourcesChanged();
}

/** The public URL of this Worker, without a trailing slash. */
function publicUrl(env: Env): string {
  return env.BETTER_AUTH_URL.replace(/\/+$/, "");
}

/**
 * The protected `/mcp` endpoint.
 *
 * `requireMcpAuth` verifies the bearer token's signature, issuer, audience and
 * expiry against the auth server's JWKS, and answers an unauthenticated request
 * with the 401 + `WWW-Authenticate` challenge that makes a client start the
 * OAuth flow. Only then is the tenant resolved and the MCP handler called, with
 * the tenant carried inside `authInfo` rather than in module state.
 */
function mcpEndpoint(request: Request, env: Env, auth: Auth): Promise<Response> {
  const guard = requireMcpAuth(
    auth,
    async (verifiedRequest, claims) => {
      const tenant = await resolveTenant(env, claims);

      if (tenant === null) {
        // The token is valid but its user is no longer a member of that company
        // (removed or demoted since the token was issued). A fresh token would
        // not help: the membership is the authority, so the request stops here.
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32001,
              message:
                "Your access token is valid, but your membership of this company is no longer active. Ask a company admin to restore it, then reconnect the server.",
            },
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }

      const authorization = verifiedRequest.headers.get("authorization") ?? "";
      return handler.fetch(verifiedRequest, {
        authInfo: {
          token: authorization.replace(/^Bearer\s+/i, ""),
          clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
          scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
          expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
          extra: { tenant },
        },
      });
    },
    // The audience must match the resource the mcp() plugin issued tokens for.
    { resource: `${publicUrl(env)}/mcp` },
  );

  return guard(request);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Everything Better Auth serves: /api/auth/* (sign-up, sign-in, OAuth) and
    // the /.well-known/* discovery documents MCP clients look for.
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return createAuth(env).handler(request);
    }

    if (url.pathname === "/mcp") {
      return mcpEndpoint(request, env, createAuth(env));
    }

    // The two small pages the OAuth flow needs. They are ours, so the sign-in
    // and consent screens look like this product rather than a third party.
    if (url.pathname === "/sign-in") {
      return request.method === "POST"
        ? handleSignIn(request, createAuth(env))
        : renderSignInPage(request);
    }

    if (url.pathname === "/consent") {
      return request.method === "POST"
        ? handleConsent(request, createAuth(env))
        : renderConsentPage(request, createAuth(env));
    }

    // A person opening the deployed URL gets a short human explanation instead
    // of a 404, because the Worker has no other front page yet.
    if (url.pathname === "/") {
      return new Response(
        `Stockroom notes MCP server\n\nThe connector URL is ${publicUrl(env)}/mcp. Add it in Claude or ChatGPT and sign in when asked.\n`,
        { headers: { "content-type": "text/plain; charset=utf-8" } },
      );
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
