import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { callTool, useWidget, Waiting } from "./host";
import { formatNumber } from "./lib/parts";

type Plan = { plan: string; planName: string; used: number; limit: number; month: string; imports: boolean; reports: boolean };

/**
 * Plan and usage, with an Upgrade button that asks the SERVER for a Stripe Checkout link
 * and opens it OUTSIDE the chat. There is no checkout, card field or payment form in
 * this widget: payment happens on Stripe's own page.
 */
function PlanStatus() {
  const { app, data, connectionError } = useWidget<Plan>("PlanStatus");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function upgrade(plan: "pro" | "business") {
    if (!app) return;
    setBusy(true);
    setError(null);
    const result = await callTool<{ checkoutUrl: string }>(app, "upgrade_plan", { plan });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    if (result.data.checkoutUrl) await app.openLink({ url: result.data.checkoutUrl });
  }

  if (!data) return <Waiting error={connectionError} />;
  const percent = Math.min(100, Math.round((data.used / Math.max(1, data.limit)) * 100));

  return (
    <section aria-label="Plan and usage">
      <h2>{data.planName} plan</h2>
      <p>
        {formatNumber(data.used)} of {formatNumber(data.limit)} units used in {data.month} ({percent}%)
      </p>
      <div className="bar-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="Usage this month">
        <div className="bar" style={{ width: `${percent}%` }} />
      </div>
      <p className="muted">
        Bulk imports {data.imports ? "included" : "not included"} · Reports {data.reports ? "included" : "not included"}
      </p>
      {data.plan !== "business" && (
        <div className="row">
          {data.plan === "free" && (
            <button disabled={busy} onClick={() => upgrade("pro")}>
              Upgrade to Pro
            </button>
          )}
          <button className="primary" disabled={busy} onClick={() => upgrade("business")}>
            Upgrade to Business
          </button>
        </div>
      )}
      {data.plan !== "business" && <p className="muted">Opens Stripe's page in your browser. Only an admin can upgrade.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PlanStatus />
  </StrictMode>,
);