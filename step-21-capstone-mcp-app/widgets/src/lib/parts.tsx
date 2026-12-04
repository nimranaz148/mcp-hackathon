import type { CSSProperties, ReactNode } from "react";

/**
 * The widget library: small parts with the same props and the same theme tokens
 * (widget.css), so any widget can compose them and the model can reason about them by
 * name. React escapes every value rendered here; no value is ever set as raw HTML.
 */

const money = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
export const formatNumber = (value: number) => money.format(value);

export type KpiProps = { label: string; value: number | string; format: "money" | "number" | "percent" | "text"; hint?: string };

/** One headline number with a label and an optional note. */
export function KpiCard({ label, value, format, hint }: KpiProps) {
  const shown =
    typeof value === "number"
      ? format === "percent"
        ? `${value > 0 ? "+" : ""}${formatNumber(value)}%`
        : formatNumber(value)
      : value;
  return (
    <div className="kpi" role="group" aria-label={label}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{shown}</div>
      {hint && <div className="muted kpi-hint">{hint}</div>}
    </div>
  );
}

export type BarChartProps = { title: string; points: { label: string; value: number }[]; max?: number };

/** Horizontal bars with the value written at the end of each, so no legend or tooltip is needed. */
export function BarChart({ title, points, max = 12 }: BarChartProps) {
  const shown = points.slice(0, max);
  const top = Math.max(...shown.map((p) => p.value), 1);
  return (
    <section aria-label={title}>
      {title && <h2>{title}</h2>}
      {shown.length === 0 && <p className="muted">No data yet.</p>}
      {shown.map((p) => (
        <div className="bar-row" key={p.label}>
          <span>{p.label}</span>
          <div className="bar-track" aria-hidden="true">
            <div className="bar" style={{ width: `${Math.max(0, (p.value / top) * 100)}%` } as CSSProperties} />
          </div>
          <span className="num">{formatNumber(p.value)}</span>
        </div>
      ))}
      {points.length > shown.length && <p className="muted">Showing the top {shown.length} of {points.length}.</p>}
    </section>
  );
}

export type DataTableProps = {
  title: string;
  columns: { key: string; label: string; numeric?: boolean }[];
  rows: Record<string, string | number>[];
};

/** A plain table. Numbers are right-aligned and formatted. */
export function DataTable({ title, columns, rows }: DataTableProps) {
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.numeric ? "num" : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c.key} className={c.numeric ? "num" : undefined}>
                  {typeof row[c.key] === "number" ? formatNumber(row[c.key] as number) : row[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function Grid({ children }: { children: ReactNode }) {
  return <div className="grid">{children}</div>;
}