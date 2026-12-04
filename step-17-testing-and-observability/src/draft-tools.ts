import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MAX_DRAFT_LINES, missingForSubmit, type Draft } from "./draft-logic";
import { createOrder } from "./order-service";
import { getUserState, rateLimited } from "./rate-limit";
import type { Tenant } from "./tenant";

/**
 * A draft order built over several messages ("add 10 of the rice... and the
 * customer is Karachi Foods... now submit"). The draft lives in the user's own
 * UserState Durable Object, so it survives between tool calls even though the
 * /mcp handler keeps nothing in memory. Submitting writes to Neon through the same
 * createOrder as the create_order tool.
 */

const draftShape = z.object({
  customerId: z.string().nullable(),
  orderedOn: z.string().nullable(),
  items: z.array(z.object({ productId: z.string(), quantity: z.number() })),
  lineCount: z.number(),
});

function describeDraft(draft: Draft) {
  return {
    customerId: draft.customerId,
    orderedOn: draft.orderedOn,
    items: draft.items,
    lineCount: draft.items.length,
  };
}

function draftText(draft: Draft): string {
  if (draft.items.length === 0 && !draft.customerId) return "The draft is empty.";
  return (
    `Draft order: customer ${draft.customerId ?? "(not set)"}, date ${draft.orderedOn ?? "(not set)"}, ${draft.items.length} line(s)` +
    (draft.items.length ? ":\n" + draft.items.map((i) => `- ${i.productId} × ${i.quantity}`).join("\n") : ".")
  );
}

export function registerDraftTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "add_to_draft",
    {
      title: "Add to draft order",
      description:
        "Add a product line to the user's draft order, and optionally set the customer and order date. Use it when the user builds an order over several messages. Adding the same product again increases its quantity. The draft is private to this user and is cleared automatically after a day of no changes. Nothing is saved to the sales records until submit_draft.",
      inputSchema: z.object({
        productId: z.string().min(1).max(100).describe("Product id to add."),
        quantity: z.number().int().positive().max(100000).describe("How many to add."),
        customerId: z.string().min(1).max(100).optional().describe("Customer id for the order. Set once; send again to change it."),
        orderedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").optional().describe("Order date, YYYY-MM-DD."),
      }),
      outputSchema: draftShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ productId, quantity, customerId, orderedOn }) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      const result = await getUserState(tenant).add({ productId, quantity, customerId, orderedOn });
      if (!result.ok) return { content: [{ type: "text", text: result.message }], isError: true };
      return { content: [{ type: "text", text: draftText(result.draft) }], structuredContent: describeDraft(result.draft) };
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View draft order",
      description: `Show the user's current draft order: customer, date and product lines (at most ${MAX_DRAFT_LINES}). Use it before submitting, or when the user asks what is in their draft.`,
      inputSchema: z.object({}),
      outputSchema: draftShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const draft = await getUserState(tenant).view();
      return { content: [{ type: "text", text: draftText(draft) }], structuredContent: describeDraft(draft) };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear draft order",
      description: "Throw away the user's draft order. Use it when the user wants to start over. It does not affect any saved order.",
      inputSchema: z.object({}),
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      await getUserState(tenant).clear();
      return { content: [{ type: "text", text: "The draft was cleared." }], structuredContent: { cleared: true } };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit draft order",
      description:
        "Turn the user's draft order into a real order. Needs a customer, a date and at least one line; if something is missing it says what. The draft is cleared only after the order is saved, so a failure keeps the draft for another try. Confirm with the user before calling it.",
      inputSchema: z.object({}),
      outputSchema: z.object({ orderId: z.string(), lines: z.number(), total: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async () => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      const state = getUserState(tenant);
      const draft = await state.view();
      const missing = missingForSubmit(draft);
      if (missing.length > 0) {
        return {
          content: [{ type: "text", text: `The draft is not ready. It still needs ${missing.join("; ")}.` }],
          isError: true,
        };
      }

      const result = await createOrder(tenant, {
        customerId: draft.customerId!,
        orderedOn: draft.orderedOn!,
        items: draft.items,
      });
      if (!result.ok) {
        return { content: [{ type: "text", text: `${result.message} The draft was kept; fix it and submit again.` }], isError: true };
      }

      // Only now is it safe to forget the draft.
      await state.clear();
      return {
        content: [{ type: "text", text: `Created order ${result.orderId} with ${result.lines} line(s), total ${result.total}. The draft was cleared.` }],
        structuredContent: { orderId: result.orderId, lines: result.lines, total: result.total },
      };
    },
  );
}
