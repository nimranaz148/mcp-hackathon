/**
 * Scoring for the tool-selection evals. Pure, so it is unit-tested and shared by the
 * runner (scripts/run-evals.mjs) and the tests.
 */

/** Which screen a tool shows in clients that support widgets (null: text only). */
export const WIDGET_BY_TOOL = {
  list_products: "StockTable",
  show_reorder_form: "ReorderForm",
  show_inventory_dashboard: "InventoryDashboard",
  create_purchase_order: "PurchaseOrderCard",
  get_purchase_order: "PurchaseOrderCard",
  approve_purchase_order: "PurchaseOrderCard",
  submit_po_draft: "PurchaseOrderCard",
};

/** Is every key of `expected` present in `actual` with an equal value? */
export function argsMatch(expected, actual) {
  if (!expected) return true;
  return Object.entries(expected).every(([key, value]) => JSON.stringify(actual?.[key]) === JSON.stringify(value));
}

/**
 * Scores one prompt against the tool calls the model made, in order.
 * `calls` is [{ name, input }]. The FIRST call is what the model chose to do.
 */
export function scoreEval(entry, calls) {
  const first = calls[0];
  if (!first) return { pass: false, reason: "the model called no tool" };
  if (first.name !== entry.expectTool) return { pass: false, reason: `called ${first.name}, expected ${entry.expectTool}` };
  if (!argsMatch(entry.expectArgs, first.input)) {
    return { pass: false, reason: `arguments ${JSON.stringify(first.input)} do not include ${JSON.stringify(entry.expectArgs)}` };
  }
  return { pass: true, reason: "" };
}

/** A markdown results table for one client or run. */
export function resultsTable(client, rows) {
  const passed = rows.filter((r) => r.pass).length;
  const lines = [
    `### ${client}: ${passed}/${rows.length} passed`,
    "",
    "| id | prompt | expected | result | note |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map((r) => `| ${r.id} | ${r.prompt.replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 70)} | ${r.expectTool} | ${r.pass ? "pass" : "FAIL"} | ${r.reason} |`),
  ];
  return lines.join("\n");
}