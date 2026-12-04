import { describe, expect, it } from "vitest";
import { BATCH_SIZE, importOrderId, MAX_ROWS, parseCsv, readImport, toBatches, validateRow } from "../src/csv-import";
import { ImportMessageSchema } from "../src/import-message";

const HEADER = "customer_id,product_id,quantity,ordered_on";

describe("reading the CSV", () => {
  it("handles quotes, escaped quotes and CRLF", () => {
    expect(parseCsv('a,"b,c","d ""e"""\r\n1,2,3\r\n')).toEqual([
      ["a", "b,c", 'd "e"'],
      ["1", "2", "3"],
    ]);
  });

  it("accepts the right header and numbers the data rows from 1", () => {
    const read = readImport(`${HEADER}\ncus-1,prd-1,2,2026-12-01\ncus-2,prd-2,5,2026-12-02\n`);
    expect(read.ok && read.rows.map((r) => r.rowNumber)).toEqual([1, 2]);
  });

  it("refuses a wrong header, an empty file and a header with no rows", () => {
    expect(readImport("customer,product,qty,date\n1,2,3,4").ok).toBe(false);
    expect(readImport("   \n").ok).toBe(false);
    expect(readImport(HEADER + "\n").ok).toBe(false);
  });

  it("refuses a file over the row limit", () => {
    const rows = Array.from({ length: MAX_ROWS + 1 }, () => "c,p,1,2026-12-01").join("\n");
    const read = readImport(`${HEADER}\n${rows}`);
    expect(read.ok).toBe(false);
  });
});

describe("checking one row", () => {
  const row = (cells: string[]) => validateRow({ rowNumber: 7, cells });

  it("accepts a good row", () => {
    expect(row(["cus-1", "prd-1", "3", "2026-12-01"])).toMatchObject({ ok: true, row: { quantity: 3, rowNumber: 7 } });
  });

  it("gives a reason for each kind of bad row", () => {
    const reason = (cells: string[]) => {
      const r = row(cells);
      return r.ok ? "" : r.reason;
    };
    expect(reason(["cus-1", "prd-1", "3"])).toContain("columns");
    expect(reason(["", "prd-1", "3", "2026-12-01"])).toContain("customer_id");
    expect(reason(["c", "p", "two", "2026-12-01"])).toContain("whole number");
    expect(reason(["c", "p", "0", "2026-12-01"])).toContain("between 1 and 100000");
    expect(reason(["c", "p", "1", "2026-13-45"])).toContain("not a date");
    expect(reason(["c", "p", "1", "01/12/2026"])).toContain("not a date");
  });
});

describe("batching and idempotency", () => {
  it("cuts rows into batches of 50", () => {
    const batches = toBatches(Array.from({ length: 120 }, (_, i) => i));
    expect(batches.map((b) => b.length)).toEqual([BATCH_SIZE, BATCH_SIZE, 20]);
  });

  it("derives the same order id for the same import and row, and different ones otherwise", () => {
    const id = "8f3c2a10-1111-4222-8333-444455556666";
    expect(importOrderId(id, 4)).toBe(importOrderId(id, 4));
    expect(importOrderId(id, 4)).not.toBe(importOrderId(id, 5));
    expect(importOrderId(id, 4)).not.toBe(importOrderId("11111111-2222-4333-8444-555566667777", 4));
  });
});

describe("queue message", () => {
  const good = { envelope: { orgId: "o", userId: "u", requestId: "r" }, importId: "i", rows: [{ rowNumber: 1, cells: ["a"] }] };

  it("needs the tenant envelope", () => {
    expect(ImportMessageSchema.safeParse(good).success).toBe(true);
    expect(ImportMessageSchema.safeParse({ ...good, envelope: undefined }).success).toBe(false);
    expect(ImportMessageSchema.safeParse({ ...good, envelope: { orgId: "", userId: "u", requestId: "r" } }).success).toBe(false);
  });
});