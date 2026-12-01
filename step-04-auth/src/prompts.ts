import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * The one prompt this server offers.
 *
 * A prompt is a ready-made message template that a *person* picks, usually from
 * a slash menu, before anything is sent to the model. The user controls when it
 * runs, which is the opposite of a tool (the model chooses) and different from a
 * resource (the user attaches data).
 *
 * Kept deliberately small: MCP's maintainers say prompts have largely fallen out
 * of use, because most clients either do not surface them or the model can do the
 * same job from a good tool description. Step 10 shows what has replaced them for
 * reusable procedures: skills served over MCP.
 */

/**
 * Registers `summarize_notes`.
 *
 * The step's brief says "an optional tag", but the step 02 notes have no tags:
 * they have a customer and a date. So the optional argument is the customer, the
 * filter people actually have. An argument nobody can fill would be worse than no
 * argument at all.
 */
export function registerNotePrompts(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize account notes",
      description:
        "Ask for a short summary of the notes saved so far, optionally only one customer's notes. Picks the notes up with list_notes (and resources when the client attaches them), then writes the summary.",
      argsSchema: z.object({
        customer: z
          .string()
          .min(1)
          .max(80)
          .optional()
          .describe(
            "Only summarize notes about this customer, for example \"Karachi Foods\". Leave empty to summarize every customer's notes.",
          ),
      }),
    },
    ({ customer }) => {
      const scope =
        customer === undefined
          ? "every customer"
          : `the customer \"${customer}\" (match the name case-insensitively)`;

      return {
        description:
          customer === undefined
            ? "Summarize the saved account notes."
            : `Summarize the saved notes about ${customer}.`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Summarize the saved account notes for ${scope}.`,
                "",
                "How to do it:",
                "1. Call `list_notes`" +
                  (customer === undefined ? "." : ` with customer: "${customer}".`),
                "2. If a note was attached to this conversation as a resource, read it with that tool too, and count it alongside the tool results.",
                "3. Write at most five bullets: who it is about, what they asked for, and any date that matters.",
                "4. Cite the note id after each bullet, so the user can open or delete it.",
                "5. If there are no notes, say so plainly. Do not invent notes, customers or dates.",
                "",
                "Keep it short enough to read on a phone, and do not repeat notes that say the same thing.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );
}
