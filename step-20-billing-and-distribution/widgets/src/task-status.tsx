import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { callTool, formatMoney, useWidget, Waiting } from "./host";

type Started = { taskId: string; status: string; year: number; years: number };
type Status = {
  reportId: string;
  year: number;
  stage: string;
  status: string;
  finished: boolean;
  reason: string | null;
  summary: string | null;
  question: string | null;
  report: { orders: number; revenue: number; topProducts: { name: string; revenue: number }[] } | null;
};

const POLL_MS = 3000;

/**
 * Progress for a report task: it polls get_report_status through the host while the
 * run is going, shows the confirmation question for a large report, offers Cancel,
 * and shows the finished report. Everything it does is a plain tool call, so it
 * works in clients that do not speak the Tasks extension.
 */
function TaskStatus() {
  const { app, data, connectionError } = useWidget<Started>("TaskStatus");
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    if (!app || !data) return;
    const result = await callTool<Status>(app, "get_report_status", { reportId: data.taskId });
    if (result.ok) setStatus(result.data);
    else setError(result.message);
  }

  // Poll until the run is finished or is waiting on a person.
  useEffect(() => {
    if (!app || !data) return;
    let stopped = false;
    const tick = async () => {
      await refresh();
      if (stopped) return;
    };
    void tick();
    const timer = setInterval(() => {
      if (!status || !(status.finished || status.status === "pending_approval")) void tick();
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, data, status?.status, status?.finished]);

  async function act(tool: "confirm_report" | "cancel_report", args: Record<string, unknown>) {
    if (!app || !data) return;
    setBusy(true);
    setError(null);
    const result = await callTool(app, tool, { reportId: data.taskId, ...args });
    setBusy(false);
    if (!result.ok) setError(result.message);
    await refresh();
  }

  if (!data) return <Waiting error={connectionError} />;
  const s = status;

  return (
    <section aria-label="Report task">
      <h2>
        Sales report {data.year}
        {data.years > 1 ? `-${data.year + data.years - 1}` : ""}
      </h2>
      {!s && <p className="muted" role="status">Starting…</p>}
      {s && (
        <p role="status">
          <strong>{s.status.replace("_", " ")}</strong>
          <span className="muted"> · step: {s.stage}</span>
        </p>
      )}

      {s?.status === "input_required" && s.question && (
        <div>
          <p>{s.question}</p>
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => act("confirm_report", { confirm: true })}>
              Run it
            </button>
            <button disabled={busy} onClick={() => act("confirm_report", { confirm: false })}>
              Don’t run
            </button>
          </div>
        </div>
      )}

      {s?.status === "pending_approval" && <p className="muted">Ready. A company admin can publish it with approve_report.</p>}
      {s?.reason && <p className="error">{s.reason}</p>}

      {s?.report && (
        <div>
          <p>
            {s.report.orders} orders, revenue {formatMoney(s.report.revenue)}.
          </p>
          <ul>
            {s.report.topProducts.slice(0, 5).map((p) => (
              <li key={p.name}>
                {p.name}: {formatMoney(p.revenue)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {s && !s.finished && s.status !== "input_required" && (
        <div className="row">
          <button disabled={busy} onClick={() => act("cancel_report", {})}>
            Cancel
          </button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);