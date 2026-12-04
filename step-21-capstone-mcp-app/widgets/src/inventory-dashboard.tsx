import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useWidget, Waiting } from "./host";
import { BarChart, DataTable, Grid, KpiCard } from "./lib/parts";

type Part =
  | { type: "kpi"; id: string; label: string; value: number | string; format: "money" | "number" | "percent" | "text"; hint?: string }
  | { type: "chart"; id: string; title: string; points: { label: string; value: number }[] }
  | { type: "table"; id: string; title: string; columns: { key: string; label: string; numeric?: boolean }[]; rows: Record<string, string | number>[] };

type DashboardData = { focus: string; parts: Part[] };

/**
 * The inventory dashboard: it renders the parts the server composed for the user's intent.
 * Only the three approved part types are drawn; anything else in the data is skipped,
 * so the data can never make the screen show something unexpected.
 */
function InventoryDashboard() {
  const { data, connectionError } = useWidget<DashboardData>("InventoryDashboard");
  if (!data) return <Waiting error={connectionError} />;

  const kpis = data.parts.filter((p): p is Extract<Part, { type: "kpi" }> => p.type === "kpi");
  const others = data.parts.filter((p) => p.type === "chart" || p.type === "table");

  return (
    <div className="dash" aria-label={`Inventory dashboard, ${data.focus}`}>
      {kpis.length > 0 && (
        <Grid>
          {kpis.map((k) => (
            <KpiCard key={k.id} label={k.label} value={k.value} format={k.format} hint={k.hint} />
          ))}
        </Grid>
      )}
      {others.map((p) =>
        p.type === "chart" ? <BarChart key={p.id} title={p.title} points={p.points} /> : p.type === "table" ? <DataTable key={p.id} title={p.title} columns={p.columns} rows={p.rows} /> : null,
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <InventoryDashboard />
  </StrictMode>,
);