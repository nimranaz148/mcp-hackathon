import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { callTool, formatMoney, useWidget, Waiting } from "./host";

type Order = { orderId: string; orderedOn: string; customerId: string; customerName: string; lines: number; total: number };
type OrdersResult = { orders: Order[]; nextCursor: string | null; pageSize: number };

/**
 * A paged table for list_orders. React escapes every value it renders, so a
 * customer name can never inject markup into the page.
 */
function OrdersTable() {
  const { app, data, input, connectionError } = useWidget<OrdersResult>("OrdersTable");
  const [orders, setOrders] = useState<Order[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The first page is what the model's tool call returned.
  useEffect(() => {
    if (data) {
      setOrders(data.orders);
      setCursor(data.nextCursor);
    }
  }, [data]);

  async function loadMore() {
    if (!app || !cursor) return;
    setLoading(true);
    setError(null);
    // Keep the filters the model used, and ask for the next page.
    const { cursor: _old, ...filters } = input ?? {};
    const result = await callTool<OrdersResult>(app, "list_orders", { ...filters, cursor });
    setLoading(false);
    if (!result.ok) return setError(result.message);
    setOrders((current) => [...current, ...result.data.orders]);
    setCursor(result.data.nextCursor);
  }

  if (!data) return <Waiting error={connectionError} />;
  if (orders.length === 0) return <p className="muted">No orders matched these filters.</p>;

  return (
    <section aria-label="Orders">
      <h2>Orders ({orders.length}{cursor ? "+" : ""})</h2>
      <table>
        <thead>
          <tr>
            <th>Order</th>
            <th>Date</th>
            <th>Customer</th>
            <th className="num">Lines</th>
            <th className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.orderId}>
              <td>{o.orderId}</td>
              <td>{o.orderedOn}</td>
              <td>{o.customerName}</td>
              <td className="num">{o.lines}</td>
              <td className="num">{formatMoney(o.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {error && <p className="error" role="alert">{error}</p>}
      {cursor && (
        <div className="row">
          <button onClick={loadMore} disabled={loading}>
            {loading ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
