import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { callTool, formatMoney, useWidget, Waiting } from "./host";

type GroupBy = "month" | "product" | "customer";
type SummaryRow = { group_key: string; revenue: number } & Record<string, string | number | null>;
type SummaryResult = { groupBy: GroupBy; rows: SummaryRow[]; rowCount: number };

const GROUPS: { value: GroupBy; label: string }[] = [
  { value: "month", label: "By month" },
  { value: "product", label: "By product" },
  { value: "customer", label: "By customer" },
];

/** A bar chart of revenue for get_sales_summary, with buttons to regroup it. */
function SalesChart() {
  const { app, data, connectionError } = useWidget<SummaryResult>("SalesChart");
  const [result, setResult] = useState<SummaryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (data) setResult(data);
  }, [data]);

  async function regroup(groupBy: GroupBy) {
    if (!app || groupBy === result?.groupBy) return;
    setLoading(true);
    setError(null);
    const next = await callTool<SummaryResult>(app, "get_sales_summary", { groupBy });
    setLoading(false);
    if (!next.ok) return setError(next.message);
    setResult(next.data);
  }

  if (!result) return <Waiting error={connectionError} />;

  // Long tails are cut to the top 12 so the chart stays readable.
  const rows = result.rows.slice(0, 12);
  const max = Math.max(...rows.map((r) => Number(r.revenue)), 1);

  return (
    <section aria-label="Sales chart">
      <h2>Revenue {GROUPS.find((g) => g.value === result.groupBy)?.label.toLowerCase()}</h2>
      <div className="row" role="group" aria-label="Group by">
        {GROUPS.map((g) => (
          <button key={g.value} aria-pressed={g.value === result.groupBy} onClick={() => regroup(g.value)} disabled={loading}>
            {g.label}
          </button>
        ))}
      </div>
      {rows.length === 0 && <p className="muted">No sales data yet.</p>}
      {/* Each bar is labelled with its value directly, so no legend or tooltip is needed. */}
      {rows.map((r) => (
        <div className="bar-row" key={r.group_key}>
          <span>{r.group_key}</span>
          <div className="bar-track" aria-hidden="true">
            <div className="bar" style={{ width: `${(Number(r.revenue) / max) * 100}%` }} />
          </div>
          <span className="num">{formatMoney(Number(r.revenue))}</span>
        </div>
      ))}
      {result.rows.length > rows.length && <p className="muted">Showing the top {rows.length} of {result.rows.length}.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
