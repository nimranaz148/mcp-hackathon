import { describe, expect, it } from "vitest";
import { aggregatePage, mergePages, summarize, type PageLine } from "../src/report-logic";

const line = (order_id: string, month: string, customer: string, product: string | null, revenue: number | null): PageLine => ({
  order_id,
  month,
  customer,
  product,
  revenue,
});

describe("one page", () => {
  const rows = [
    line("o1", "2026-01", "Acme", "Rice", 100),
    line("o1", "2026-01", "Acme", "Tea", 50),
    line("o2", "2026-02", "Bravo", "Rice", 200),
  ];

  it("adds revenue by month, product and customer, and counts orders not lines", () => {
    const page = aggregatePage(rows, 200);
    expect(page.orders).toBe(2);
    expect(page.revenue).toBe(350);
    expect(page.byMonth).toEqual({ "2026-01": 150, "2026-02": 200 });
    expect(page.byProduct).toEqual({ Rice: 300, Tea: 50 });
    expect(page.nextCursor).toBe("o2");
    expect(page.full).toBe(false);
  });

  it("counts an order with no lines, and moves the cursor past it", () => {
    const page = aggregatePage([...rows, line("o3", "2026-03", "Acme", null, null)], 200);
    expect(page.orders).toBe(3);
    expect(page.revenue).toBe(350);
    expect(page.nextCursor).toBe("o3");
  });

  it("is full when the page held a full page of orders", () => {
    expect(aggregatePage(rows, 2).full).toBe(true);
  });

  it("is a pure function: reading the same page twice gives the same answer (safe to retry)", () => {
    expect(aggregatePage(rows)).toEqual(aggregatePage(rows));
  });
});

describe("merging pages", () => {
  it("adds pages up, in any order, to the same report", () => {
    const a = aggregatePage([line("o1", "2026-01", "Acme", "Rice", 100)]);
    const b = aggregatePage([line("o2", "2026-01", "Bravo", "Rice", 40), line("o2", "2026-02", "Bravo", "Tea", 10)]);
    const forward = mergePages(2026, [a, b]);
    expect(forward).toEqual(mergePages(2026, [b, a]));
    expect(forward.orders).toBe(2);
    expect(forward.revenue).toBe(150);
    expect(forward.byMonth).toEqual([
      { month: "2026-01", revenue: 140 },
      { month: "2026-02", revenue: 10 },
    ]);
    expect(forward.topProducts[0]).toEqual({ name: "Rice", revenue: 140 });
  });

  it("keeps only the top ten", () => {
    const lines = Array.from({ length: 15 }, (_, i) => line(`o${i}`, "2026-01", `C${i}`, `P${i}`, i + 1));
    expect(mergePages(2026, [aggregatePage(lines)]).topCustomers).toHaveLength(10);
  });

  it("summarises an empty year without inventing numbers", () => {
    expect(summarize(mergePages(2026, []))).toContain("No sales");
  });
});