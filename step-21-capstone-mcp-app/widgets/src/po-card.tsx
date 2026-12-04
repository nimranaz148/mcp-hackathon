import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useWidget, Waiting } from "./host";
import { formatNumber } from "./lib/parts";

type Po = { poId: string; supplier: string; status: string; note: string; lines: { productId: string; name: string; quantity: number; unitCost: number }[]; total: number };

const NEXT: Record<string, string> = {
  draft: "Waiting for a manager to approve it.",
  approved: "Approved. Record it with receive_purchase_order when the goods arrive.",
  received: "Received: the stock has been added.",
  cancelled: "Cancelled.",
};

/** A read-only purchase-order card. Approving and cancelling ask for a typed confirmation, so they happen in the chat, not here. */
function PoCard() {
  const { data, connectionError } = useWidget<Po>("PurchaseOrderCard");
  if (!data) return <Waiting error={connectionError} />;
  return (
    <section aria-label={`Purchase order ${data.poId}`}>
      <h2>
        {data.poId} · {data.supplier}
      </h2>
      <p>
        <strong>{data.status}</strong> <span className="muted">· {NEXT[data.status] ?? ""}</span>
      </p>
      <table>
        <thead>
          <tr>
            <th>Product</th>
            <th className="num">Qty</th>
            <th className="num">Unit cost</th>
            <th className="num">Line total</th>
          </tr>
        </thead>
        <tbody>
          {data.lines.map((l) => (
            <tr key={l.productId}>
              <td>{l.name}</td>
              <td className="num">{formatNumber(l.quantity)}</td>
              <td className="num">{formatNumber(l.unitCost)}</td>
              <td className="num">{formatNumber(l.quantity * l.unitCost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        <strong>Total {formatNumber(data.total)}</strong>
      </p>
      {data.note && <p className="muted">Note: {data.note}</p>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PoCard />
  </StrictMode>,
);