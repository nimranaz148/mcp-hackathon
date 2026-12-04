import { planAllows } from "./billing";
import { forTenant } from "./db";
import { importOrderId, validateRow } from "./csv-import";
import { ImportMessageSchema, type ImportMessage } from "./import-message";
import { lookupRoute } from "./router";

/**
 * The queue consumer: runs later, in batches, with no request and no token.
 *
 * For each message it
 *  1. validates the envelope (a malformed message can never succeed, so it is
 *     acknowledged and logged rather than retried forever),
 *  2. checks the import exists for that company,
 *  3. RE-CHECKS in the database that the user who started it is still a member of
 *     that company: the user may have been removed or demoted since the request, so
 *     the role captured then is never trusted. If not, the import is marked refused
 *     with a reason and nothing is written,
 *  4. validates each row and writes the good ones through the tenant router, so
 *     row-level security applies, keyed by import id and row number so a retry
 *     never creates a duplicate order.
 *
 * Retry rules: a bad row is a permanent failure, so it is recorded and the message
 * still succeeds. A database or network error is transient, so the message is
 * retried (with a delay), and after max_retries it moves to the dead-letter queue.
 */

/** Roles that may import orders: anyone who may create an order. */
const IMPORT_ROLES = new Set(["member", "admin", "owner"]);

export async function handleImportBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const parsed = ImportMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      // Permanent: no company to record a failure against. Log the shape, not the data.
      console.error("order-imports: dropped a malformed message", { id: message.id, issues: parsed.error.issues.length });
      message.ack();
      continue;
    }

    try {
      await processMessage(env, parsed.data);
      message.ack();
    } catch (error) {
      // Transient (database, network): try again later; the dead-letter queue catches repeats.
      console.error("order-imports: will retry", { id: message.id, attempts: message.attempts, error: String(error) });
      message.retry({ delaySeconds: Math.min(300, 15 * message.attempts) });
    }
  }
}

async function processMessage(env: Env, message: ImportMessage): Promise<void> {
  const { envelope, importId, rows } = message;
  const route = await lookupRoute(env, envelope.orgId);
  const tenant = { orgId: envelope.orgId, dbBinding: route.dbBinding };

  // 2. The import must exist for this company (RLS hides other companies' rows).
  const [importRows] = await forTenant<{ user_id: string; status: string }[][]>(env, tenant, (tx) => [
    tx.query("select user_id, status from sales.imports where org_id = $1 and import_id = $2", [envelope.orgId, importId]),
  ]);
  const record = importRows[0];
  if (!record || record.user_id !== envelope.userId) {
    console.error("order-imports: no matching import for this envelope", { importId, orgId: envelope.orgId });
    return; // acknowledged: retrying cannot make an unknown import appear
  }
  if (record.status === "refused") return;

  // 3. Authority at run time: the user must STILL be a member, right now.
  const member = await env.AUTH_DB.prepare("select role from member where organizationId = ? and userId = ? limit 1")
    .bind(envelope.orgId, envelope.userId)
    .first<{ role: string }>();
  if (member === null || !IMPORT_ROLES.has(member.role)) {
    const reason =
      member === null
        ? "The user who started this import is no longer a member of the company."
        : `The user's role (${member.role}) may no longer import orders.`;
    await forTenant(env, tenant, (tx) => [
      tx.query(
        "update sales.imports set status = 'refused', refused_reason = $3, updated_at = now() where org_id = $1 and import_id = $2 and status <> 'done'",
        [envelope.orgId, importId, reason],
      ),
    ]);
    return;
  }

  // The plan may have been cancelled since the import was queued: stop at this check.
  if (!(await planAllows(envelope.orgId, "imports"))) {
    await forTenant(env, tenant, (tx) => [
      tx.query(
        "update sales.imports set status = 'refused', refused_reason = $3, updated_at = now() where org_id = $1 and import_id = $2 and status <> 'done'",
        [envelope.orgId, importId, "The company's plan no longer includes bulk imports."],
      ),
    ]);
    return;
  }

  // 4a. Shape-check every row, then look up which customers and products exist.
  const checked = rows.map((raw) => validateRow(raw));
  const good = checked.flatMap((c) => (c.ok ? [c.row] : []));

  const [customers, products, already] = await forTenant<
    [{ customer_id: string }[], { product_id: string }[], { row_number: number }[]]
  >(env, tenant, (tx) => [
    tx.query("select customer_id from sales.customers where org_id = $1 and customer_id = any($2::text[])", [
      envelope.orgId,
      good.map((r) => r.customerId),
    ]),
    tx.query("select product_id from sales.products where org_id = $1 and product_id = any($2::text[])", [
      envelope.orgId,
      good.map((r) => r.productId),
    ]),
    // Rows an earlier delivery of this message already recorded: skip them.
    tx.query("select row_number from sales.import_rows where org_id = $1 and import_id = $2 and row_number = any($3::int[])", [
      envelope.orgId,
      importId,
      rows.map((r) => r.rowNumber),
    ]),
  ]);
  const knownCustomers = new Set(customers.map((c) => c.customer_id));
  const knownProducts = new Set(products.map((p) => p.product_id));
  const done = new Set(already.map((r) => Number(r.row_number)));

  // 4b. Decide each row's outcome, then write them all in ONE transaction.
  type Outcome = { rowNumber: number; ok: true; row: (typeof good)[number] } | { rowNumber: number; ok: false; reason: string };
  const outcomes: Outcome[] = [];
  for (const [i, c] of checked.entries()) {
    const rowNumber = rows[i].rowNumber;
    if (done.has(rowNumber)) continue;
    if (!c.ok) outcomes.push({ rowNumber, ok: false, reason: c.reason });
    else if (!knownCustomers.has(c.row.customerId)) outcomes.push({ rowNumber, ok: false, reason: `unknown customer ${c.row.customerId}` });
    else if (!knownProducts.has(c.row.productId)) outcomes.push({ rowNumber, ok: false, reason: `unknown product ${c.row.productId}` });
    else outcomes.push({ rowNumber, ok: true, row: c.row });
  }

  await forTenant(env, tenant, (tx) => [
    ...outcomes.flatMap((o) => {
      if (!o.ok) {
        return [
          tx.query(
            "insert into sales.import_rows (org_id, import_id, row_number, status, error) values ($1, $2, $3, 'failed', $4) on conflict do nothing",
            [envelope.orgId, importId, o.rowNumber, o.reason.slice(0, 200)],
          ),
        ];
      }
      const orderId = importOrderId(importId, o.rowNumber);
      return [
        tx.query(
          "insert into sales.orders (org_id, order_id, customer_id, ordered_on) values ($1, $2, $3, $4::date) on conflict do nothing",
          [envelope.orgId, orderId, o.row.customerId, o.row.orderedOn],
        ),
        tx.query(
          `insert into sales.order_items (org_id, order_id, product_id, quantity, unit_price)
           select $1, $2, $3, $4, p.list_price from sales.products p where p.org_id = $1 and p.product_id = $3
           on conflict do nothing`,
          [envelope.orgId, orderId, o.row.productId, o.row.quantity],
        ),
        tx.query(
          "insert into sales.import_rows (org_id, import_id, row_number, status, order_id) values ($1, $2, $3, 'ok', $4) on conflict do nothing",
          [envelope.orgId, importId, o.rowNumber, orderId],
        ),
      ];
    }),
    // Recount from the recorded rows instead of adding to a counter: running the
    // same message twice leaves the same totals.
    tx.query(
      `update sales.imports i set
         rows_done = (select count(*) from sales.import_rows r where r.org_id = i.org_id and r.import_id = i.import_id and r.status = 'ok'),
         rows_failed = (select count(*) from sales.import_rows r where r.org_id = i.org_id and r.import_id = i.import_id and r.status = 'failed'),
         status = case when (select count(*) from sales.import_rows r where r.org_id = i.org_id and r.import_id = i.import_id) >= i.total_rows then 'done' else 'running' end,
         updated_at = now()
       where i.org_id = $1 and i.import_id = $2 and i.status <> 'refused'`,
      [envelope.orgId, importId],
    ),
  ]);
}