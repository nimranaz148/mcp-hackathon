import { env } from "cloudflare:workers";
import { forTenant } from "./db";
import type { Tenant } from "./tenant";

export type NewOrder = {
  customerId: string;
  orderedOn: string;
  items: { productId: string; quantity: number }[];
};

export type OrderResult =
  | { ok: true; orderId: string; lines: number; total: number }
  | { ok: false; message: string };

/**
 * Validates and writes one order for the caller's company.
 *
 * Shared by `create_order` and `submit_draft`, so a draft goes through exactly the
 * same checks, price copy and transaction as an order created in one call.
 */
export async function createOrder(tenant: Tenant, { customerId, orderedOn, items }: NewOrder): Promise<OrderResult> {
  // Validate customer (scoped to this company; runs under RLS).
  const customerRows = await forTenant<{ customer_id: string }[][]>(env, tenant, (tx) => [
    tx.query("select customer_id from sales.customers where org_id = $1 and customer_id = $2", [tenant.orgId, customerId]),
  ]);
  if ((customerRows[0] ?? []).length === 0) {
    return { ok: false, message: `Customer ${customerId} not found for this company.` };
  }

  // Validate products (scoped to this company; runs under RLS).
  const productIds = items.map((i) => i.productId);
  const foundRows = await forTenant<{ product_id: string }[][]>(env, tenant, (tx) => [
    tx.query("select product_id from sales.products where org_id = $1 and product_id = any($2::text[])", [tenant.orgId, productIds]),
  ]);
  const foundSet = new Set((foundRows[0] ?? []).map((r) => r.product_id));
  const missing = productIds.filter((id) => !foundSet.has(id));
  if (missing.length > 0) {
    return { ok: false, message: `Unknown product(s) for this company: ${missing.join(", ")}` };
  }

  const orderId = `ord-${crypto.randomUUID().slice(0, 8)}`;

  // Write order + lines in one transaction, copying list_price into unit_price.
  await forTenant(env, tenant, (tx) => [
    tx.query("insert into sales.orders (org_id, order_id, customer_id, ordered_on) values ($1, $2, $3, $4::date)", [
      tenant.orgId,
      orderId,
      customerId,
      orderedOn,
    ]),
    ...items.map((it) =>
      tx.query(
        `insert into sales.order_items (org_id, order_id, product_id, quantity, unit_price)
         select $1, $2, $3, $4, p.list_price
           from sales.products p
          where p.org_id = $1 and p.product_id = $3`,
        [tenant.orgId, orderId, it.productId, it.quantity],
      ),
    ),
  ]);

  // Compute total (scoped to this company; runs under RLS).
  const totalResult = await forTenant<{ total: number }[][]>(env, tenant, (tx) => [
    tx.query(
      "select coalesce(sum(quantity * unit_price), 0)::float8 as total from sales.order_items where org_id = $1 and order_id = $2",
      [tenant.orgId, orderId],
    ),
  ]);
  const total = Number(totalResult[0]?.[0]?.total ?? 0);

  return { ok: true, orderId, lines: items.length, total };
}