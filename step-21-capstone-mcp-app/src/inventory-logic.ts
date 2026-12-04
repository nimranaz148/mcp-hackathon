/**
 * Stockroom Inventory's rules as plain functions (no Cloudflare imports), so they are
 * unit-tested: stock levels, reorder suggestions, the purchase-order lifecycle and the
 * dashboard parts.
 */

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------

/** A stock level is the sum of the product's movements. It is never stored. */
export const stockLevel = (deltas: readonly number[]): number => deltas.reduce((sum, d) => sum + d, 0);

export const isLow = (level: number, reorderPoint: number): boolean => level <= reorderPoint;

/**
 * How many to order: enough to get from the current level back up to
 * `reorderPoint + reorderQty`, never less than one reorder quantity once the product is
 * low, and nothing when it is not low.
 */
export function suggestQuantity(level: number, reorderPoint: number, reorderQty: number): number {
  if (!isLow(level, reorderPoint)) return 0;
  return Math.max(reorderQty, reorderPoint + reorderQty - level);
}

export type StockRow = {
  productId: string;
  sku: string;
  name: string;
  supplierId: string;
  supplierName: string;
  stock: number;
  reorderPoint: number;
  reorderQty: number;
  unitCost: number;
};

export type Suggestion = { supplierId: string; supplierName: string; lines: { productId: string; name: string; quantity: number; unitCost: number }[]; total: number };

const money = (n: number) => Math.round(n * 100) / 100;

/** Low-stock products grouped into one suggested purchase order per supplier (worst first inside each). */
export function suggestOrders(rows: readonly StockRow[]): Suggestion[] {
  const bySupplier = new Map<string, Suggestion>();
  for (const row of [...rows].sort((a, b) => a.stock - a.reorderPoint - (b.stock - b.reorderPoint))) {
    const quantity = suggestQuantity(row.stock, row.reorderPoint, row.reorderQty);
    if (quantity === 0) continue;
    const entry = bySupplier.get(row.supplierId) ?? { supplierId: row.supplierId, supplierName: row.supplierName, lines: [], total: 0 };
    entry.lines.push({ productId: row.productId, name: row.name, quantity, unitCost: row.unitCost });
    entry.total = money(entry.total + quantity * row.unitCost);
    bySupplier.set(row.supplierId, entry);
  }
  return [...bySupplier.values()].sort((a, b) => b.total - a.total);
}

/** Would this movement take the level below zero? */
export const wouldGoNegative = (level: number, delta: number): boolean => level + delta < 0;

// ---------------------------------------------------------------------------
// Purchase orders
// ---------------------------------------------------------------------------

export type PoStatus = "draft" | "approved" | "received" | "cancelled";

const TRANSITIONS: Record<PoStatus, readonly PoStatus[]> = {
  draft: ["approved", "cancelled"],
  approved: ["received", "cancelled"],
  received: [],
  cancelled: [],
};

export const canTransition = (from: PoStatus, to: PoStatus): boolean => TRANSITIONS[from].includes(to);

export type PoLine = { productId: string; quantity: number; unitCost: number };
export const poTotal = (lines: readonly PoLine[]): number => money(lines.reduce((sum, l) => sum + l.quantity * l.unitCost, 0));

export const MAX_PO_LINES = 40;
export const MAX_PO_QUANTITY = 100_000;

/** Checks the lines of a new purchase order (shape only; products and supplier are checked against the database). */
export function validateLines(lines: readonly { productId: string; quantity: number }[]): string | null {
  if (lines.length === 0) return "A purchase order needs at least one line.";
  if (lines.length > MAX_PO_LINES) return `A purchase order has at most ${MAX_PO_LINES} lines.`;
  const seen = new Set<string>();
  for (const line of lines) {
    if (seen.has(line.productId)) return `Product ${line.productId} appears twice. Combine the quantities into one line.`;
    seen.add(line.productId);
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_PO_QUANTITY) {
      return `Quantity for ${line.productId} must be a whole number from 1 to ${MAX_PO_QUANTITY}.`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Dashboard: the same approved parts as step 19 (kpi, chart, table)
// ---------------------------------------------------------------------------

export const FOCUSES = ["overview", "low_stock", "purchasing"] as const;
export type Focus = (typeof FOCUSES)[number];
export const PART_TYPES = ["kpi", "chart", "table"] as const;

export type KpiPart = { type: "kpi"; id: string; label: string; value: number | string; format: "money" | "number" | "percent" | "text"; hint?: string };
export type ChartPart = { type: "chart"; id: string; title: string; points: { label: string; value: number }[] };
export type TablePart = {
  type: "table";
  id: string;
  title: string;
  columns: { key: string; label: string; numeric?: boolean }[];
  rows: Record<string, string | number>[];
};
export type Part = KpiPart | ChartPart | TablePart;

export type InventoryData = {
  products: StockRow[];
  categoryValue: { label: string; value: number }[];
  openPos: { poId: string; supplierName: string; status: string; total: number }[];
};

export function buildInventoryDashboard(focus: Focus, data: InventoryData): Part[] {
  const stockValue = money(data.products.reduce((sum, p) => sum + Math.max(0, p.stock) * p.unitCost, 0));
  const low = data.products.filter((p) => isLow(p.stock, p.reorderPoint));
  const openValue = money(data.openPos.reduce((sum, po) => sum + po.total, 0));

  const lowTable: TablePart = {
    type: "table",
    id: "low-table",
    title: "Low stock",
    columns: [
      { key: "name", label: "Product" },
      { key: "supplier", label: "Supplier" },
      { key: "stock", label: "In stock", numeric: true },
      { key: "point", label: "Reorder at", numeric: true },
    ],
    rows: low.slice(0, 15).map((p) => ({ name: p.name, supplier: p.supplierName, stock: p.stock, point: p.reorderPoint })),
  };
  const poTable: TablePart = {
    type: "table",
    id: "po-table",
    title: "Open purchase orders",
    columns: [
      { key: "po", label: "Order" },
      { key: "supplier", label: "Supplier" },
      { key: "status", label: "Status" },
      { key: "total", label: "Total", numeric: true },
    ],
    rows: data.openPos.slice(0, 15).map((po) => ({ po: po.poId, supplier: po.supplierName, status: po.status, total: po.total })),
  };

  switch (focus) {
    case "low_stock":
      return [
        { type: "kpi", id: "low-count", label: "Low-stock products", value: low.length, format: "number", hint: `of ${data.products.length}` },
        { type: "kpi", id: "out", label: "Out of stock", value: data.products.filter((p) => p.stock <= 0).length, format: "number" },
        lowTable,
      ];
    case "purchasing":
      return [
        { type: "kpi", id: "open-count", label: "Open orders", value: data.openPos.length, format: "number" },
        { type: "kpi", id: "open-value", label: "Open order value", value: openValue, format: "money" },
        poTable,
      ];
    default:
      return [
        { type: "kpi", id: "value", label: "Stock value", value: stockValue, format: "money" },
        { type: "kpi", id: "low-count", label: "Low-stock products", value: low.length, format: "number", hint: `of ${data.products.length}` },
        { type: "kpi", id: "open-count", label: "Open orders", value: data.openPos.length, format: "number", hint: openValue ? String(openValue) : undefined },
        { type: "chart", id: "category-value", title: "Stock value by category", points: data.categoryValue.map((c) => ({ label: c.label, value: money(c.value) })) },
        lowTable,
      ];
  }
}

export function summarizeDashboard(focus: Focus, parts: Part[]): string {
  const kpis = parts.filter((p): p is KpiPart => p.type === "kpi").map((k) => `${k.label}: ${k.value}${k.hint ? ` (${k.hint})` : ""}`);
  const tables = parts.filter((p): p is TablePart => p.type === "table");
  return [`Inventory dashboard (${focus}): ${kpis.join("; ")}.`, ...tables.map((t) => `${t.title}: ${t.rows.slice(0, 5).map((r) => Object.values(r)[0]).join(", ") || "none"}.`)].join("\n");
}