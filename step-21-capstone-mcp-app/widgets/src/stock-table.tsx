import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { callTool, useWidget, Waiting } from "./host";
import { formatNumber } from "./lib/parts";

type Product = { productId: string; sku: string; name: string; category: string; supplier: string; stock: number; reorderPoint: number; low: boolean; unitCost: number };
type Result = { products: Product[]; nextCursor: string | null };

/** Products with stock levels; low stock is flagged in words as well as colour. React escapes every value. */
function StockTable() {
  const { app, data, input, connectionError } = useWidget<Result>("StockTable");
  const [products, setProducts] = useState<Product[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (data) {
      setProducts(data.products);
      setCursor(data.nextCursor);
    }
  }, [data]);

  async function more() {
    if (!app || !cursor) return;
    setBusy(true);
    setError(null);
    const { cursor: _old, ...filters } = input ?? {};
    const result = await callTool<Result>(app, "list_products", { ...filters, cursor });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    setProducts((current) => [...current, ...result.data.products]);
    setCursor(result.data.nextCursor);
  }

  if (!data) return <Waiting error={connectionError} />;
  if (products.length === 0) return <p className="muted">No products matched.</p>;

  return (
    <section aria-label="Stock">
      <h2>Stock ({products.length}{cursor ? "+" : ""})</h2>
      <table>
        <thead>
          <tr>
            <th>Product</th>
            <th>Supplier</th>
            <th className="num">In stock</th>
            <th className="num">Reorder at</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.productId}>
              <td>{p.name}</td>
              <td>{p.supplier}</td>
              <td className="num">{formatNumber(p.stock)}</td>
              <td className="num">{formatNumber(p.reorderPoint)}</td>
              <td>{p.low ? <strong className="error">LOW</strong> : <span className="muted">ok</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {error && <p className="error" role="alert">{error}</p>}
      {cursor && (
        <div className="row">
          <button onClick={more} disabled={busy}>{busy ? "Loading…" : "Load more"}</button>
        </div>
      )}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StockTable />
  </StrictMode>,
);