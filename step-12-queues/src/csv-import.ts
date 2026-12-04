/**
 * Reading and checking an order CSV, as plain functions (no Cloudflare imports),
 * so the rules can be unit-tested and the producer and consumer share them.
 *
 * One row is one single-line order:
 *   customer_id,product_id,quantity,ordered_on
 */

export const CSV_HEADER = ["customer_id", "product_id", "quantity", "ordered_on"] as const;
export const MAX_CSV_CHARS = 200_000;
export const MAX_ROWS = 5000;
/** Rows per queue message. Small enough to retry cheaply, big enough to batch the SQL. */
export const BATCH_SIZE = 50;

export type ImportRow = {
  rowNumber: number;
  customerId: string;
  productId: string;
  quantity: number;
  orderedOn: string;
};

/** A row exactly as read from the file: nothing has been checked yet. */
export type RawRow = { rowNumber: number; cells: string[] };

/** Splits CSV text into rows of cells. Handles quoted cells, "" escapes and CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

/** Checks the size limits and the header, and returns the data rows (numbered from 1). */
export function readImport(text: string): { ok: true; rows: RawRow[] } | { ok: false; message: string } {
  if (text.length > MAX_CSV_CHARS) {
    return { ok: false, message: `The CSV is ${text.length} characters; the limit is ${MAX_CSV_CHARS}. Split it into several imports.` };
  }
  const all = parseCsv(text);
  if (all.length === 0) return { ok: false, message: "The CSV is empty." };

  const header = all[0].map((h) => h.trim().toLowerCase());
  if (header.length !== CSV_HEADER.length || CSV_HEADER.some((name, i) => header[i] !== name)) {
    return { ok: false, message: `The header must be exactly: ${CSV_HEADER.join(",")}. Found: ${all[0].join(",")}.` };
  }
  const data = all.slice(1);
  if (data.length === 0) return { ok: false, message: "The CSV has a header but no rows." };
  if (data.length > MAX_ROWS) {
    return { ok: false, message: `The CSV has ${data.length} rows; the limit is ${MAX_ROWS}. Split it into several imports.` };
  }
  return { ok: true, rows: data.map((cells, i) => ({ rowNumber: i + 1, cells })) };
}

const isRealDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

/** Validates one row's shape. Whether the customer and product exist is checked against the database. */
export function validateRow(raw: RawRow): { ok: true; row: ImportRow } | { ok: false; rowNumber: number; reason: string } {
  const fail = (reason: string) => ({ ok: false as const, rowNumber: raw.rowNumber, reason });
  if (raw.cells.length !== CSV_HEADER.length) return fail(`expected ${CSV_HEADER.length} columns, found ${raw.cells.length}`);

  const [customerId, productId, quantityText, orderedOn] = raw.cells.map((c) => c.trim());
  if (!customerId || customerId.length > 100) return fail("customer_id is missing or too long");
  if (!productId || productId.length > 100) return fail("product_id is missing or too long");
  if (!/^\d+$/.test(quantityText)) return fail(`quantity "${quantityText.slice(0, 20)}" is not a whole number`);
  const quantity = Number(quantityText);
  if (quantity < 1 || quantity > 100_000) return fail("quantity must be between 1 and 100000");
  if (!isRealDate(orderedOn)) return fail(`ordered_on "${orderedOn.slice(0, 20)}" is not a date (use YYYY-MM-DD)`);

  return { ok: true, row: { rowNumber: raw.rowNumber, customerId, productId, quantity, orderedOn } };
}

/** Cuts rows into queue-message-sized batches. */
export function toBatches<T>(rows: T[], size: number = BATCH_SIZE): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < rows.length; i += size) batches.push(rows.slice(i, i + size));
  return batches;
}

/**
 * The order id for one CSV row: derived from the import and the row number, never
 * random, so a message delivered twice produces the same id and the second insert
 * is a no-op.
 */
export function importOrderId(importId: string, rowNumber: number): string {
  return `imp-${importId.replace(/-/g, "").slice(0, 12)}-${rowNumber}`;
}