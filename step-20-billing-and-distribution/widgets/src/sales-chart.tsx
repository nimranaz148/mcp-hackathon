import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { callTool, useWidget, Waiting } from "./host";
import { BarChart } from "./lib/parts";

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
      <BarChart title="" points={result.rows.map((r) => ({ label: String(r.group_key), value: Number(r.revenue) }))} />
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
