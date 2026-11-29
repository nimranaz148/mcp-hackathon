/**
 * A deliberately BAD tool, kept only so you can compare it with the good ones in
 * index.ts. It is never registered on the server: the deployed Worker has no
 * tool called `data`.
 *
 * Everything wrong with it is wrong on purpose:
 *   - the name `data` says nothing about when to use it;
 *   - there is no description, so the model has nothing to choose it by;
 *   - three untyped, unconstrained arguments let any call through, so bad
 *     input is discovered inside the function instead of being rejected;
 *   - it returns the arguments back as raw JSON with no meaning;
 *   - it carries no annotations, so a host cannot tell whether it changes data.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadTool(server: McpServer) {
  server.registerTool(
    "data",
    {
      // No title, no description, no output schema, no annotations.
      inputSchema: z.object({
        a: z.any(),
        b: z.any(),
        c: z.any(),
      }),
    },
    async (args) => ({
      content: [{ type: "text", text: JSON.stringify(args) }],
    }),
  );
}
