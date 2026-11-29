import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

/**
 * Builds one MCP server for one request.
 *
 * `createMcpHandler` calls this factory on every request, so nothing about a
 * caller is kept in module scope. The 2026-07-28 spec has no protocol session,
 * so any copy of this Worker can answer any request.
 *
 * Tool names, descriptions and input schemas are prompts for the model: they
 * are how it decides whether (and how) to call us, so they are written to be
 * read by a model, not only by a person.
 */
function createServer() {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a short, friendly greeting for one person or company name. Use this to check that the connection to this server works.",
      inputSchema: z.object({
        name: z
          .string()
          .min(1)
          .max(80)
          .describe("The person or company to greet, for example 'Ayesha' or 'Stockroom'."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! This reply came from learn-mcp-step-01 on Cloudflare Workers.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeted: name },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in one timezone. Use this when the question depends on what time it is now, or when the caller asks for the time somewhere else.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe(
            "IANA timezone name such as 'Asia/Karachi' or 'Europe/London'. Defaults to UTC when omitted.",
          ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      try {
        // Intl throws for an unknown timezone, so a bad value becomes a clear
        // message the model can recover from instead of a crash.
        const now = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: zone,
        }).format(new Date());

        return {
          content: [{ type: "text", text: `${now} (${zone})` }],
          structuredContent: { time: now, timezone: zone, iso: new Date().toISOString() },
        };
      } catch {
        return {
          content: [
            {
              type: "text",
              text: `Unknown timezone "${zone}". Use an IANA name such as "Asia/Karachi" or omit it for UTC.`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  return server;
}

// The handler itself is created once, when the Worker starts. Only the MCP
// server inside it is per request.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
