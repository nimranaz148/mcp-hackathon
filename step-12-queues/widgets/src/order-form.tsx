import { StrictMode, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { callTool, formatMoney, useWidget, Waiting } from "./host";

type FormData = {
  customers: { id: string; name: string }[];
  products: { id: string; name: string; price: number }[];
};
type Line = { productId: string; quantity: number };
type Created = { orderId: string; lines: number; total: number };

/**
 * An order-entry form. It calls create_order itself, through the host, so the
 * order goes through the same validation, transaction and row-level security as
 * a call the model makes.
 */
function OrderForm() {
  const { app, data, connectionError } = useWidget<FormData>("OrderForm");
  const [customerId, setCustomerId] = useState("");
  const [orderedOn, setOrderedOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [lines, setLines] = useState<Line[]>([{ productId: "", quantity: 1 }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);

  if (!data) return <Waiting error={connectionError} />;

  const price = (productId: string) => data.products.find((p) => p.id === productId)?.price ?? 0;
  const estimate = lines.reduce((sum, l) => sum + price(l.productId) * (l.quantity || 0), 0);
  const ready = customerId !== "" && lines.length > 0 && lines.every((l) => l.productId !== "" && l.quantity > 0);

  function setLine(index: number, patch: Partial<Line>) {
    setLines((current) => current.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!app || !ready) return;
    setBusy(true);
    setError(null);
    const result = await callTool<Created>(app, "create_order", { customerId, orderedOn, items: lines });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    setCreated(result.data);
    // Tell the model what happened without adding a visible chat message.
    await app.updateModelContext({
      content: [{ type: "text", text: `The user created order ${result.data.orderId} with total ${result.data.total}.` }],
    });
  }

  if (created) {
    return (
      <section aria-label="Order created">
        <h2 className="ok">Order {created.orderId} created</h2>
        <p>
          {created.lines} line(s), total {formatMoney(created.total)}.
        </p>
        <button
          onClick={() => {
            setCreated(null);
            setLines([{ productId: "", quantity: 1 }]);
          }}
        >
          Enter another order
        </button>
      </section>
    );
  }

  return (
    <form onSubmit={submit} aria-label="New order">
      <h2>New order</h2>
      <label>
        Customer
        <select value={customerId} onChange={(e) => setCustomerId(e.target.value)} required>
          <option value="">Choose a customer…</option>
          {data.customers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Order date
        <input type="date" value={orderedOn} onChange={(e) => setOrderedOn(e.target.value)} required />
      </label>

      {lines.map((line, i) => (
        <div className="row" key={i}>
          <select aria-label={`Product for line ${i + 1}`} value={line.productId} onChange={(e) => setLine(i, { productId: e.target.value })}>
            <option value="">Choose a product…</option>
            {data.products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({formatMoney(p.price)})
              </option>
            ))}
          </select>
          <input
            type="number"
            min={1}
            step={1}
            aria-label={`Quantity for line ${i + 1}`}
            value={line.quantity}
            onChange={(e) => setLine(i, { quantity: Math.max(0, Math.floor(Number(e.target.value))) })}
            style={{ width: 80 }}
          />
          {lines.length > 1 && (
            <button type="button" onClick={() => setLines((current) => current.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}>
              ✕
            </button>
          )}
        </div>
      ))}

      <div className="row">
        <button type="button" onClick={() => setLines((current) => [...current, { productId: "", quantity: 1 }])}>
          + Add line
        </button>
        <span className="muted">Estimated total {formatMoney(estimate)} (the server uses the current catalogue price)</span>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" type="submit" disabled={!ready || busy}>
        {busy ? "Saving…" : "Create order"}
      </button>
    </form>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
