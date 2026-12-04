/**
 * The dashboard, composed from APPROVED PARTS (book lesson 20.10, "approved-parts
 * screens"): the model chooses an intent (`focus`), the server builds a list of parts
 * from live data, and the widget renders only the part types it knows. There is no
 * HTML or script in the data: an unknown part is skipped, so neither the model nor a
 * customer's text can make the screen run anything.
 *
 * Pure functions, no Cloudflare imports, so the mapping from intent to screen is
 * unit-tested.
 */

export const FOCUSES = ["overview", "trend", "products", "customers"] as const;
export type Focus = (typeof FOCUSES)[number];

export type KpiPart = {
  type: "kpi";
  id: string;
  label: string;
  value: number | string;
  format: "money" | "number" | "percent" | "text";
  /** A short note under the value, such as "vs previous month". */
  hint?: string;
};
export type ChartPart = { type: "chart"; id: string; title: string; points: { label: string; value: number }[] };
export type TablePart = {
  type: "table";
  id: string;
  title: string;
  columns: { key: string; label: string; numeric?: boolean }[];
  rows: Record<string, string | number>[];
};
export type Part = KpiPart | ChartPart | TablePart;

/** The only part types a widget may render. */
export const PART_TYPES = ["kpi", "chart", "table"] as const;

export type Totals = { label: string; revenue: number }[];

export type DashboardData = {
  revenue: number;
  orders: number;
  months: Totals; // oldest first
  products: Totals; // best first
  customers: Totals; // best first
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

/** Change from the previous month to the latest, as a fraction (0.1 = +10%), or null with fewer than two months. */
export function monthOverMonth(months: Totals): number | null {
  if (months.length < 2) return null;
  const last = months[months.length - 1].revenue;
  const before = months[months.length - 2].revenue;
  return before > 0 ? round2((last - before) / before) : null;
}

const best = (totals: Totals) => totals.reduce<Totals[number] | null>((a, t) => (a === null || t.revenue > a.revenue ? t : a), null);

const topN = (totals: Totals, n: number): Totals => totals.slice(0, n);

const table = (id: string, title: string, firstColumn: string, totals: Totals, whole: number): TablePart => ({
  type: "table",
  id,
  title,
  columns: [
    { key: "name", label: firstColumn },
    { key: "revenue", label: "Revenue", numeric: true },
    { key: "share", label: "Share", numeric: true },
  ],
  rows: totals.map((t) => ({ name: t.label, revenue: round2(t.revenue), share: round2(share(t.revenue, whole) * 100) })),
});

/** Turns an intent and live data into the parts the widget shows. */
export function buildDashboard(focus: Focus, data: DashboardData): Part[] {
  const avg = data.orders > 0 ? round2(data.revenue / data.orders) : 0;
  const mom = monthOverMonth(data.months);
  const momKpi: KpiPart = {
    type: "kpi",
    id: "mom",
    label: "Latest month",
    value: mom === null ? "n/a" : round2(mom * 100),
    format: mom === null ? "text" : "percent",
    hint: "vs previous month",
  };
  const monthChart: ChartPart = {
    type: "chart",
    id: "months",
    title: "Revenue by month",
    points: data.months.map((m) => ({ label: m.label, value: round2(m.revenue) })),
  };

  switch (focus) {
    case "trend": {
      const peak = best(data.months);
      return [
        momKpi,
        { type: "kpi", id: "peak", label: "Best month", value: peak ? peak.label : "n/a", format: "text", hint: peak ? String(round2(peak.revenue)) : undefined },
        monthChart,
        table("months-table", "Months", "Month", [...data.months].reverse(), data.revenue),
      ];
    }
    case "products": {
      const top = data.products[0];
      return [
        { type: "kpi", id: "top-product", label: "Top product", value: top ? top.label : "n/a", format: "text", hint: top ? `${round2(share(top.revenue, data.revenue) * 100)}% of revenue` : undefined },
        { type: "kpi", id: "product-count", label: "Products sold", value: data.products.length, format: "number" },
        { type: "chart", id: "products", title: "Revenue by product", points: topN(data.products, 8).map((p) => ({ label: p.label, value: round2(p.revenue) })) },
        table("products-table", "Products", "Product", topN(data.products, 10), data.revenue),
      ];
    }
    case "customers": {
      const top = data.customers[0];
      return [
        { type: "kpi", id: "top-customer", label: "Top customer", value: top ? top.label : "n/a", format: "text", hint: top ? `${round2(share(top.revenue, data.revenue) * 100)}% of revenue` : undefined },
        { type: "kpi", id: "customer-count", label: "Active customers", value: data.customers.length, format: "number" },
        { type: "chart", id: "customers", title: "Revenue by customer", points: topN(data.customers, 8).map((c) => ({ label: c.label, value: round2(c.revenue) })) },
        table("customers-table", "Customers", "Customer", topN(data.customers, 10), data.revenue),
      ];
    }
    default:
      return [
        { type: "kpi", id: "revenue", label: "Revenue", value: round2(data.revenue), format: "money" },
        { type: "kpi", id: "orders", label: "Orders", value: data.orders, format: "number" },
        { type: "kpi", id: "avg", label: "Average order", value: avg, format: "money" },
        momKpi,
        monthChart,
        table("products-table", "Top products", "Product", topN(data.products, 5), data.revenue),
      ];
  }
}

/** A short text version of the same screen, for clients without widgets and for the model. */
export function summarizeDashboard(focus: Focus, parts: Part[]): string {
  const kpis = parts.filter((p): p is KpiPart => p.type === "kpi").map((k) => `${k.label}: ${k.value}${k.hint ? ` (${k.hint})` : ""}`);
  const tables = parts.filter((p): p is TablePart => p.type === "table");
  const lines = [`Sales dashboard (${focus}): ${kpis.join("; ")}.`];
  for (const t of tables) lines.push(`${t.title}: ${t.rows.slice(0, 5).map((r) => `${r.name} ${r.revenue}`).join(", ") || "no data"}.`);
  return lines.join("\n");
}