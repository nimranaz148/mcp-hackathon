import type { App } from "@modelcontextprotocol/ext-apps/react";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { callTool, useWidget, Waiting } from "./host";
import { formatNumber } from "./lib/parts";

type Line = { productId: string; name: string; quantity: number; unitCost: number };
type Suggestion = { supplierId: string; supplierName: string; total: number; lines: Line[] };
type Created = { poId: string; total: number };

/**
 * One card per supplier with the suggested quantities, which the user can change or
 * remove. "Create purchase order" calls create_purchase_order through the host, so it goes
 * through the same checks as the model's own call. The order is only a draft: a manager
 * approves it separately.
 */
function SupplierCard({ s, app }: { s: Suggestion; app: App | null }) {
  const [quantities, setQuantities] = useState<Record<string, number>>(() => Object.fromEntries(s.lines.map((l) => [l.productId, l.quantity])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);

  const lines = s.lines.filter((l) => (quantities[l.productId] ?? 0) > 0);
  const total = lines.reduce((sum, l) => sum + (quantities[l.productId] ?? 0) * l.unitCost, 0);

  async function create() {
    if (!app || lines.length === 0) return;
    setBusy(true);
    setError(null);
    const result = await callTool<Created>(app, "create_purchase_order", {
      supplierId: s.supplierId,
      lines: lines.map((l) => ({ productId: l.productId, quantity: quantities[l.productId] })),
    });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    setCreated(result.data);
  }

  return (
    <section aria-label={`Order for ${s.supplierName}`}>
      <h2>{s.supplierName}</h2>
      {created ? (
        <p className="ok">Created draft {created.poId} (total {formatNumber(created.total)}). A manager must approve it.</p>
      ) : (
        <>
          <table>
            <tbody>
              {s.lines.map((l) => (
                <tr key={l.productId}>
                  <td>{l.name}</td>
                  <td className="num">{formatNumber(l.unitCost)}</td>
                  <td className="num">
                    <input
                      type="number"
                      min={0}
                      step={1}
                      aria-label={`Quantity of ${l.name}`}
                      value={quantities[l.productId] ?? 0}
                      onChange={(e) => setQuantities((q) => ({ ...q, [l.productId]: Math.max(0, Math.floor(Number(e.target.value))) }))}
                      style={{ width: 80 }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row">
            <button className="primary" disabled={busy || lines.length === 0} onClick={create}>
              {busy ? "Creating…" : `Create purchase order (${formatNumber(total)})`}
            </button>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}

function ReorderForm() {
  const { app, data, connectionError } = useWidget<{ suggestions: Suggestion[] }>("ReorderForm");
  if (!data) return <Waiting error={connectionError} />;
  if (data.suggestions.length === 0) return <p className="muted">Nothing is low: no reorder needed.</p>;
  return (
    <div className="dash">
      {data.suggestions.map((s) => (
        <SupplierCard key={s.supplierId} s={s} app={app} />
      ))}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ReorderForm />
  </StrictMode>,
);