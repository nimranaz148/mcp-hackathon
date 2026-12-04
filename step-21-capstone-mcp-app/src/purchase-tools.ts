import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { confirmDestructive } from "./confirm";
import { forTenant } from "./db";
import { canTransition, MAX_PO_LINES, MAX_PO_QUANTITY, poTotal, validateLines, type PoStatus } from "./inventory-logic";
import { missingForSubmit, type PoDraft } from "./po-draft-logic";
import { getUserState, rateLimited } from "./rate-limit";
import { isAdmin, type Tenant } from "./tenant";
import { PO_CARD_URI, widgetMeta } from "./widgets";

/**
 * Purchase orders: create, look at, approve, receive and cancel, plus a draft built over
 * several messages. A purchase order moves draft -> approved -> received (or cancelled).
 * Spending money and cancelling both need a typed confirmation, and only a manager may
 * approve.
 */

type PoRow = { po_id: string; supplier_id: string; supplier: string; status: PoStatus; note: string; created_by: string; approved_by: string | null };
type LineRow = { product_id: string; name: string; quantity: number; unit_cost: number };

const poShape = z.object({
  poId: z.string(),
  supplier: z.string(),
  status: z.string(),
  note: z.string(),
  lines: z.array(z.object({ productId: z.string(), name: z.string(), quantity: z.number(), unitCost: z.number() })),
  total: z.number(),
});

const tokenField = z.string().max(2000).optional().describe("Only for clients that cannot show a confirmation form: the token from the first call, sent back with the same arguments.");
const forbidden = (action: string) => ({
  content: [{ type: "text" as const, text: `Forbidden (403): only managers can ${action}. You are staff in this company; ask a manager.` }],
  isError: true,
});
const noSuchOrder = { content: [{ type: "text" as const, text: "No such purchase order." }], isError: true };

async function loadPo(tenant: Tenant, poId: string) {
  const [orders, lines] = await forTenant<[PoRow[], LineRow[]]>(env, tenant, (tx) => [
    tx.query(
      `select o.po_id, o.supplier_id, s.name as supplier, o.status, o.note, o.created_by, o.approved_by
         from inventory.purchase_orders o join inventory.suppliers s on s.org_id = o.org_id and s.supplier_id = o.supplier_id
        where o.org_id = $1 and o.po_id = $2`,
      [tenant.orgId, poId],
    ),
    tx.query(
      `select l.product_id, p.name, l.quantity, l.unit_cost::float8 as unit_cost
         from inventory.po_lines l join inventory.products p on p.org_id = l.org_id and p.product_id = l.product_id
        where l.org_id = $1 and l.po_id = $2 order by p.name`,
      [tenant.orgId, poId],
    ),
  ]);
  if (!orders[0]) return null;
  const mapped = lines.map((l) => ({ productId: l.product_id, name: l.name, quantity: Number(l.quantity), unitCost: Number(l.unit_cost) }));
  return { order: orders[0], lines: mapped, total: poTotal(mapped) };
}

function poResult(po: NonNullable<Awaited<ReturnType<typeof loadPo>>>) {
  const structured = { poId: po.order.po_id, supplier: po.order.supplier, status: po.order.status, note: po.order.note, lines: po.lines, total: po.total };
  return {
    content: [
      {
        type: "text" as const,
        text: `${po.order.po_id} · ${po.order.supplier} · ${po.order.status} · total ${po.total}\n` + po.lines.map((l) => `- ${l.name} × ${l.quantity} @ ${l.unitCost}`).join("\n"),
      },
    ],
    structuredContent: structured,
  };
}

/** Creates a purchase order from lines, checking the supplier and that every product is that supplier's. */
async function createPo(tenant: Tenant, supplierId: string, items: { productId: string; quantity: number }[], note: string) {
  const bad = validateLines(items);
  if (bad) return { ok: false as const, message: bad };

  const [supplier, products] = await forTenant<[{ supplier_id: string }[], { product_id: string; supplier_id: string; unit_cost: number }[]]>(env, tenant, (tx) => [
    tx.query("select supplier_id from inventory.suppliers where org_id = $1 and supplier_id = $2", [tenant.orgId, supplierId]),
    tx.query("select product_id, supplier_id, unit_cost::float8 as unit_cost from inventory.products where org_id = $1 and product_id = any($2::text[])", [
      tenant.orgId,
      items.map((i) => i.productId),
    ]),
  ]);
  if (!supplier[0]) return { ok: false as const, message: `Supplier ${supplierId} not found for this company.` };
  const byId = new Map(products.map((p) => [p.product_id, p]));
  const unknown = items.filter((i) => !byId.has(i.productId)).map((i) => i.productId);
  if (unknown.length) return { ok: false as const, message: `Unknown product(s) for this company: ${unknown.join(", ")}` };
  const wrongSupplier = items.filter((i) => byId.get(i.productId)!.supplier_id !== supplierId).map((i) => i.productId);
  if (wrongSupplier.length) return { ok: false as const, message: `These products are not supplied by ${supplierId}: ${wrongSupplier.join(", ")}. A purchase order has one supplier.` };

  const poId = `po-${crypto.randomUUID().slice(0, 8)}`;
  await forTenant(env, tenant, (tx) => [
    tx.query("insert into inventory.purchase_orders (org_id, po_id, supplier_id, note, created_by) values ($1, $2, $3, $4, $5)", [tenant.orgId, poId, supplierId, note, tenant.userId]),
    ...items.map((i) =>
      // The unit cost is copied now: what we agreed to pay must not move with the catalogue.
      tx.query(
        "insert into inventory.po_lines (org_id, po_id, product_id, quantity, unit_cost) select $1, $2, p.product_id, $4, p.unit_cost from inventory.products p where p.org_id = $1 and p.product_id = $3",
        [tenant.orgId, poId, i.productId, i.quantity],
      ),
    ),
  ]);
  return { ok: true as const, poId };
}

export function registerPurchaseTools(server: McpServer, tenant: Tenant): void {
  // -------------------------------------------------------------------------
  server.registerTool(
    "create_purchase_order",
    {
      title: "Create a purchase order",
      description:
        "Create a purchase order (status draft) for one supplier with one or more product lines. Every product must be supplied by that supplier. The unit cost is copied from the catalogue now. A manager must approve it before it can be received. Use it when the user already knows what to order; use show_reorder_form when they want suggestions.",
      inputSchema: z.object({
        supplierId: z.string().min(1).max(100).describe("The supplier id."),
        lines: z
          .array(z.object({ productId: z.string().min(1).max(100).describe("Product id."), quantity: z.number().int().min(1).max(MAX_PO_QUANTITY).describe("Quantity to order.") }))
          .min(1)
          .max(MAX_PO_LINES)
          .describe("The lines of the order."),
        note: z.string().max(300).default("").describe("A short note for the supplier or the team."),
      }),
      outputSchema: poShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: widgetMeta(PO_CARD_URI),
    },
    async ({ supplierId, lines, note }) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;
      const created = await createPo(tenant, supplierId, lines, note);
      if (!created.ok) return { content: [{ type: "text", text: created.message }], isError: true };
      return poResult((await loadPo(tenant, created.poId))!);
    },
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    "get_purchase_order",
    {
      title: "Show a purchase order",
      description: "Show one purchase order: supplier, status, lines and total. Without an id it shows the most recent one. Shows a purchase-order card in clients that support widgets.",
      inputSchema: z.object({ poId: z.string().min(1).max(100).optional().describe("The purchase order id, for example po-1a2b3c4d.") }),
      outputSchema: poShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: widgetMeta(PO_CARD_URI),
    },
    async ({ poId }) => {
      let id = poId;
      if (!id) {
        const [latest] = await forTenant<[{ po_id: string }[]]>(env, tenant, (tx) => [
          tx.query("select po_id from inventory.purchase_orders where org_id = $1 order by created_at desc limit 1", [tenant.orgId]),
        ]);
        id = latest[0]?.po_id;
      }
      const po = id ? await loadPo(tenant, id) : null;
      return po ? poResult(po) : noSuchOrder;
    },
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    "approve_purchase_order",
    {
      title: "Approve a purchase order",
      description:
        "Approve a draft purchase order so it can be sent to the supplier and received. Managers only. Approving commits the company to spend money, so the user is asked to type the order id to confirm.",
      inputSchema: z.object({ poId: z.string().min(1).max(100).describe("The purchase order id."), confirmationToken: tokenField }),
      outputSchema: poShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: widgetMeta(PO_CARD_URI),
    },
    async ({ poId, confirmationToken }, ctx) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;
      if (!isAdmin(tenant)) return forbidden("approve purchase orders");

      const po = await loadPo(tenant, poId);
      if (!po) return noSuchOrder;
      if (!canTransition(po.order.status, "approved")) {
        return { content: [{ type: "text", text: `${poId} is ${po.order.status}; only a draft can be approved.` }], isError: true };
      }

      const confirmation = await confirmDestructive({
        server,
        ctx,
        tenant,
        tool: "approve_purchase_order",
        args: { poId, confirmationToken },
        summary: `This approves ${poId} to ${po.order.supplier} for a total of ${po.total}, which commits the company to pay it.`,
        word: poId,
      });
      if (confirmation) return confirmation;

      await forTenant(env, tenant, (tx) => [
        tx.query("update inventory.purchase_orders set status = 'approved', approved_by = $3, updated_at = now() where org_id = $1 and po_id = $2 and status = 'draft'", [tenant.orgId, poId, tenant.userId]),
      ]);
      return poResult((await loadPo(tenant, poId))!);
    },
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    "receive_purchase_order",
    {
      title: "Receive a purchase order",
      description:
        "Record that an approved purchase order has arrived: every line is added to stock and the order is marked received. It can only be done once per order. Staff and managers may do it.",
      inputSchema: z.object({ poId: z.string().min(1).max(100).describe("The purchase order id.") }),
      outputSchema: z.object({ poId: z.string(), received: z.number().describe("Lines added to stock.") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ poId }) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;
      const po = await loadPo(tenant, poId);
      if (!po) return noSuchOrder;
      if (!canTransition(po.order.status, "received")) {
        return { content: [{ type: "text", text: `${poId} is ${po.order.status}; only an approved order can be received.` }], isError: true };
      }

      // One statement: the status flips and the stock movements are written together, and a
      // second call finds nothing to update, so nothing is added twice.
      const [added] = await forTenant<[{ product_id: string }[]]>(env, tenant, (tx) => [
        tx.query(
          `with done as (
             update inventory.purchase_orders set status = 'received', updated_at = now()
              where org_id = $1 and po_id = $2 and status = 'approved' returning po_id)
           insert into inventory.stock_movements (org_id, product_id, delta, reason, note, user_id)
           select $1, l.product_id, l.quantity, 'receipt', 'PO ' || $2, $3
             from inventory.po_lines l join done on done.po_id = l.po_id where l.org_id = $1
           returning product_id`,
          [tenant.orgId, poId, tenant.userId],
        ),
      ]);
      return {
        content: [{ type: "text", text: added.length === 0 ? `${poId} was already received; nothing was added.` : `Received ${poId}: ${added.length} line(s) added to stock.` }],
        structuredContent: { poId, received: added.length },
      };
    },
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    "cancel_purchase_order",
    {
      title: "Cancel a purchase order",
      description: "Cancel a draft or approved purchase order. A received order cannot be cancelled. The user is asked to type CANCEL to confirm.",
      inputSchema: z.object({ poId: z.string().min(1).max(100).describe("The purchase order id."), confirmationToken: tokenField }),
      outputSchema: poShape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: widgetMeta(PO_CARD_URI),
    },
    async ({ poId, confirmationToken }, ctx) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;
      const po = await loadPo(tenant, poId);
      if (!po) return noSuchOrder;
      if (!canTransition(po.order.status, "cancelled")) {
        return { content: [{ type: "text", text: `${poId} is ${po.order.status} and cannot be cancelled.` }], isError: true };
      }
      const confirmation = await confirmDestructive({
        server,
        ctx,
        tenant,
        tool: "cancel_purchase_order",
        args: { poId, confirmationToken },
        summary: `This cancels ${poId} to ${po.order.supplier} (total ${po.total}).`,
        word: "CANCEL",
      });
      if (confirmation) return confirmation;

      await forTenant(env, tenant, (tx) => [
        tx.query("update inventory.purchase_orders set status = 'cancelled', updated_at = now() where org_id = $1 and po_id = $2 and status in ('draft', 'approved')", [tenant.orgId, poId]),
      ]);
      return poResult((await loadPo(tenant, poId))!);
    },
  );

  // =========================================================================
  // Extra 1: a purchase-order draft built over several messages (Durable Object)
  // =========================================================================
  const draftShape = z.object({ supplierId: z.string().nullable(), note: z.string().nullable(), lines: z.array(z.object({ productId: z.string(), quantity: z.number() })), lineCount: z.number() });
  const describe = (d: PoDraft) => ({ supplierId: d.supplierId, note: d.note, lines: d.lines, lineCount: d.lines.length });
  const draftText = (d: PoDraft) =>
    d.lines.length === 0 && !d.supplierId ? "The draft is empty." : `Draft purchase order: supplier ${d.supplierId ?? "(not set)"}, ${d.lines.length} line(s)${d.lines.length ? ":\n" + d.lines.map((l) => `- ${l.productId} × ${l.quantity}`).join("\n") : "."}`;

  server.registerTool(
    "add_to_po_draft",
    {
      title: "Add to the purchase-order draft",
      description:
        "Add a product line to the user's private purchase-order draft, optionally setting the supplier and a note. Use it when the user builds an order over several messages. Adding the same product again raises its quantity. A draft has one supplier and is cleared after a day of no changes. Nothing is saved to the purchase orders until submit_po_draft.",
      inputSchema: z.object({
        productId: z.string().min(1).max(100).describe("Product id to add."),
        quantity: z.number().int().min(1).max(MAX_PO_QUANTITY).describe("How many to add."),
        supplierId: z.string().min(1).max(100).optional().describe("The supplier for this order. Set once."),
        note: z.string().max(300).optional().describe("A short note for the order."),
      }),
      outputSchema: draftShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ productId, quantity, supplierId, note }) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;
      const result = await getUserState(tenant).add({ productId, quantity, supplierId, note });
      if (!result.ok) return { content: [{ type: "text", text: result.message }], isError: true };
      return { content: [{ type: "text", text: draftText(result.draft) }], structuredContent: describe(result.draft) };
    },
  );

  server.registerTool(
    "view_po_draft",
    {
      title: "View the purchase-order draft",
      description: "Show the user's current purchase-order draft: supplier, note and lines. Use it before submitting.",
      inputSchema: z.object({}),
      outputSchema: draftShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const draft = await getUserState(tenant).view();
      return { content: [{ type: "text", text: draftText(draft) }], structuredContent: describe(draft) };
    },
  );

  server.registerTool(
    "clear_po_draft",
    {
      title: "Clear the purchase-order draft",
      description: "Throw away the user's purchase-order draft. It does not affect any saved purchase order.",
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
    "submit_po_draft",
    {
      title: "Submit the purchase-order draft",
      description: "Turn the user's draft into a purchase order (status draft, awaiting a manager's approval). Needs a supplier and at least one line. The draft is cleared only after the order is saved, so a failure keeps it. Confirm with the user before calling.",
      inputSchema: z.object({}),
      outputSchema: poShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: widgetMeta(PO_CARD_URI),
    },
    async () => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;
      const state = getUserState(tenant);
      const draft = await state.view();
      const missing = missingForSubmit(draft);
      if (missing.length > 0) return { content: [{ type: "text", text: `The draft is not ready. It still needs ${missing.join("; ")}.` }], isError: true };

      const created = await createPo(tenant, draft.supplierId!, draft.lines, draft.note ?? "");
      if (!created.ok) return { content: [{ type: "text", text: `${created.message} The draft was kept; fix it and submit again.` }], isError: true };
      await state.clear();
      return poResult((await loadPo(tenant, created.poId))!);
    },
  );
}
