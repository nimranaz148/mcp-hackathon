import { describe, expect, it } from "vitest";
import {
  buildInventoryDashboard,
  canTransition,
  FOCUSES,
  isLow,
  PART_TYPES,
  poTotal,
  stockLevel,
  suggestOrders,
  suggestQuantity,
  summarizeDashboard,
  validateLines,
  wouldGoNegative,
  type InventoryData,
  type StockRow,
} from "../src/inventory-logic";

const row = (patch: Partial<StockRow>): StockRow => ({
  productId: "p1",
  sku: "S1",
  name: "Rice",
  supplierId: "sup-a",
  supplierName: "Agri",
  stock: 10,
  reorderPoint: 20,
  reorderQty: 40,
  unitCost: 100,
  ...patch,
});

describe("stock", () => {
  it("is the sum of the movements, never stored", () => {
    expect(stockLevel([50, -5, -10, 20])).toBe(55);
    expect(stockLevel([])).toBe(0);
  });

  it("is low at or below the reorder point", () => {
    expect(isLow(20, 20)).toBe(true);
    expect(isLow(21, 20)).toBe(false);
  });

  it("refuses a movement that would go below zero", () => {
    expect(wouldGoNegative(5, -6)).toBe(true);
    expect(wouldGoNegative(5, -5)).toBe(false);
  });
});

describe("reorder suggestions", () => {
  it("suggests nothing for a product that is not low", () => {
    expect(suggestQuantity(25, 20, 40)).toBe(0);
  });

  it("brings a low product back up to reorder point + reorder quantity", () => {
    expect(suggestQuantity(10, 20, 40)).toBe(50); // 20 + 40 - 10
    expect(suggestQuantity(20, 20, 40)).toBe(40);
    expect(suggestQuantity(-5, 20, 40)).toBe(65);
  });

  it("groups low products into one order per supplier, biggest first, with totals", () => {
    const suggestions = suggestOrders([
      row({ productId: "p1", supplierId: "sup-a", supplierName: "Agri", stock: 10, unitCost: 100 }),
      row({ productId: "p2", name: "Flour", supplierId: "sup-a", supplierName: "Agri", stock: 5, unitCost: 50 }),
      row({ productId: "p3", name: "Soap", supplierId: "sup-b", supplierName: "Clean", stock: 500, unitCost: 5 }),
      row({ productId: "p4", name: "Tea", supplierId: "sup-c", supplierName: "Golden", stock: 0, reorderPoint: 5, reorderQty: 5, unitCost: 10 }),
    ]);
    expect(suggestions.map((s) => s.supplierId)).toEqual(["sup-a", "sup-c"]);
    expect(suggestions[0].lines.map((l) => l.productId)).toEqual(["p2", "p1"]); // worst first
    expect(suggestions[0].total).toBe(55 * 50 + 50 * 100);
  });
});

describe("purchase-order lifecycle", () => {
  it("moves draft -> approved -> received, and cancels from draft or approved", () => {
    expect(canTransition("draft", "approved")).toBe(true);
    expect(canTransition("approved", "received")).toBe(true);
    expect(canTransition("draft", "cancelled")).toBe(true);
    expect(canTransition("approved", "cancelled")).toBe(true);
  });

  it("never skips or reverses a step", () => {
    expect(canTransition("draft", "received")).toBe(false);
    expect(canTransition("received", "cancelled")).toBe(false);
    expect(canTransition("cancelled", "approved")).toBe(false);
    expect(canTransition("approved", "draft")).toBe(false);
  });

  it("totals the lines", () => {
    expect(poTotal([{ productId: "a", quantity: 3, unitCost: 10.5 }, { productId: "b", quantity: 2, unitCost: 4 }])).toBe(39.5);
  });

  it("checks the lines of a new order", () => {
    expect(validateLines([])).toContain("at least one");
    expect(validateLines([{ productId: "a", quantity: 0 }])).toContain("whole number");
    expect(validateLines([{ productId: "a", quantity: 1 }, { productId: "a", quantity: 2 }])).toContain("twice");
    expect(validateLines([{ productId: "a", quantity: 5 }])).toBeNull();
  });
});

describe("dashboard parts", () => {
  const data: InventoryData = {
    products: [row({ productId: "p1", stock: 10 }), row({ productId: "p2", name: "Tea", stock: 100, unitCost: 10 })],
    categoryValue: [{ label: "Grains", value: 1000 }],
    openPos: [{ poId: "po-1", supplierName: "Agri", status: "approved", total: 500 }],
  };

  it("builds a different screen per focus, with only approved part types", () => {
    const screens = FOCUSES.map((f) => buildInventoryDashboard(f, data));
    expect(new Set(screens.map((s) => s.map((p) => p.id).join(","))).size).toBe(FOCUSES.length);
    for (const screen of screens) for (const part of screen) expect(PART_TYPES).toContain(part.type);
  });

  it("shows stock value, low-stock count and open orders on the overview", () => {
    const parts = buildInventoryDashboard("overview", data);
    expect(parts.find((p) => p.id === "value")).toMatchObject({ value: 10 * 100 + 100 * 10 });
    expect(parts.find((p) => p.id === "low-count")).toMatchObject({ value: 1 });
    expect(parts.find((p) => p.id === "open-count")).toMatchObject({ value: 1 });
  });

  it("copes with an empty company and summarises in text", () => {
    const empty: InventoryData = { products: [], categoryValue: [], openPos: [] };
    for (const f of FOCUSES) expect(() => buildInventoryDashboard(f, empty)).not.toThrow();
    expect(summarizeDashboard("overview", buildInventoryDashboard("overview", data))).toContain("Inventory dashboard");
  });
});