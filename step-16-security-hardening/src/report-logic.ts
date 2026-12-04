/**
 * Building a sales report out of pages, as plain functions.
 *
 * The Workflow reads orders in pages and each page step returns only a small
 * aggregate (not the rows), so a step's saved output stays small however big the
 * year is. `mergePages` adds the pages up. Adding is order-independent and each
 * page is a pure function of the database, which is what makes a retried step safe.
 */

export const PAGE_SIZE = 200;
export const TOP_N = 10;

export type Totals = Record<string, number>;

export type PageAggregate = {
  orders: number;
  revenue: number;
  byMonth: Totals;
  byProduct: Totals;
  byCustomer: Totals;
  /** Last order id read, or null when the page was empty. The next page starts after it. */
  nextCursor: string | null;
  /** True when the page was full, so there may be more. */
  full: boolean;
};

/** One order line as the page query returns it (revenue is null for an order with no lines). */
export type PageLine = {
  order_id: string;
  month: string;
  customer: string;
  product: string | null;
  revenue: number | null;
};

const add = (totals: Totals, key: string, amount: number) => {
  totals[key] = Math.round(((totals[key] ?? 0) + amount) * 100) / 100;
};

/** Aggregates the rows of one page. */
export function aggregatePage(lines: PageLine[], pageSize: number = PAGE_SIZE): PageAggregate {
  const aggregate: PageAggregate = { orders: 0, revenue: 0, byMonth: {}, byProduct: {}, byCustomer: {}, nextCursor: null, full: false };
  const orderIds = new Set<string>();
  for (const line of lines) {
    orderIds.add(line.order_id);
    if (aggregate.nextCursor === null || line.order_id > aggregate.nextCursor) aggregate.nextCursor = line.order_id;
    if (line.revenue === null || line.product === null) continue;
    const revenue = Number(line.revenue);
    aggregate.revenue = Math.round((aggregate.revenue + revenue) * 100) / 100;
    add(aggregate.byMonth, line.month, revenue);
    add(aggregate.byProduct, line.product, revenue);
    add(aggregate.byCustomer, line.customer, revenue);
  }
  aggregate.orders = orderIds.size;
  aggregate.full = orderIds.size >= pageSize;
  return aggregate;
}

export type Report = {
  year: number;
  /** How many calendar years the report covers, starting at year. */
  years: number;
  orders: number;
  revenue: number;
  byMonth: { month: string; revenue: number }[];
  topProducts: { name: string; revenue: number }[];
  topCustomers: { name: string; revenue: number }[];
};

const mergeTotals = (target: Totals, source: Totals) => {
  for (const [key, value] of Object.entries(source)) add(target, key, value);
};

const top = (totals: Totals, n: number) =>
  Object.entries(totals)
    .map(([name, revenue]) => ({ name, revenue }))
    .sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name))
    .slice(0, n);

/** Adds the pages up into the finished report. */
export function mergePages(year: number, pages: PageAggregate[], years: number = 1): Report {
  const byMonth: Totals = {};
  const byProduct: Totals = {};
  const byCustomer: Totals = {};
  let orders = 0;
  let revenue = 0;
  for (const page of pages) {
    orders += page.orders;
    revenue = Math.round((revenue + page.revenue) * 100) / 100;
    mergeTotals(byMonth, page.byMonth);
    mergeTotals(byProduct, page.byProduct);
    mergeTotals(byCustomer, page.byCustomer);
  }
  return {
    year,
    years,
    orders,
    revenue,
    byMonth: Object.keys(byMonth)
      .sort()
      .map((month) => ({ month, revenue: byMonth[month] })),
    topProducts: top(byProduct, TOP_N),
    topCustomers: top(byCustomer, TOP_N),
  };
}

/** A short text summary, for a tool result. */
export function summarize(report: Report): string {
  const best = report.byMonth.reduce<{ month: string; revenue: number } | null>(
    (a, m) => (a === null || m.revenue > a.revenue ? m : a),
    null,
  );
  return [
    `${report.years > 1 ? `${report.year}-${report.year + report.years - 1}` : report.year}: ${report.orders} order(s), revenue ${report.revenue}.`,
    best ? `Best month ${best.month} (${best.revenue}).` : "No sales in this year.",
    report.topProducts[0] ? `Top product ${report.topProducts[0].name} (${report.topProducts[0].revenue}).` : "",
    report.topCustomers[0] ? `Top customer ${report.topCustomers[0].name} (${report.topCustomers[0].revenue}).` : "",
  ]
    .filter(Boolean)
    .join(" ");
}