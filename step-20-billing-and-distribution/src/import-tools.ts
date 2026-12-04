import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { featureRefusal, meter, planAllows } from "./billing";
import { importUnits } from "./billing-logic";
import { BATCH_SIZE, MAX_CSV_CHARS, readImport, toBatches } from "./csv-import";
import { forTenant } from "./db";
import type { ImportMessage } from "./import-message";
import { rateLimited } from "./rate-limit";
import { newEnvelope, type Tenant } from "./tenant";

/**
 * Bulk order import: the tool only RECORDS the import and QUEUES the work, then
 * answers at once. The rows are written later by the queue consumer
 * (import-consumer.ts), which is why a long file never holds a tool call open.
 */

type ImportRecord = {
  import_id: string;
  status: string;
  total_rows: number;
  rows_done: number;
  rows_failed: number;
  refused_reason: string | null;
  created_at: string;
};

const statusShape = z.object({
  importId: z.string(),
  status: z.string().describe("queued, running, done or refused."),
  totalRows: z.number(),
  rowsDone: z.number(),
  rowsFailed: z.number(),
  finished: z.boolean(),
  refusedReason: z.string().nullable(),
  failures: z.array(z.object({ row: z.number(), reason: z.string() })).describe("A sample of failed rows."),
  moreFailures: z.number().describe("How many failed rows are not listed."),
});

const MAX_LISTED_FAILURES = 10;

export function registerImportTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Bulk import orders",
      description: `Import many orders from CSV text, one single-line order per row. The header must be exactly: customer_id,product_id,quantity,ordered_on (dates as YYYY-MM-DD). Up to ${MAX_CSV_CHARS} characters. The import runs in the background: this tool returns an import id at once, and the orders appear over the next moments. Call get_import_status with that id to follow it. Rows with a problem are skipped and reported, the rest still import.`,
      inputSchema: z.object({
        csv: z.string().min(10).max(MAX_CSV_CHARS).describe("The CSV text, header row first."),
      }),
      outputSchema: z.object({
        importId: z.string(),
        totalRows: z.number(),
        batches: z.number().describe("How many background jobs the rows were split into."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ csv }) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      const read = readImport(csv);
      if (!read.ok) return { content: [{ type: "text", text: read.message }], isError: true };

      // The plan must include imports, and the import costs units (one per ten rows).
      if (!(await planAllows(tenant.orgId, "imports"))) return featureRefusal("imports");
      const blocked = await meter(tenant, importUnits(read.rows.length));
      if (blocked) return blocked;

      const importId = crypto.randomUUID();
      await forTenant(env, tenant, (tx) => [
        tx.query("insert into sales.imports (org_id, import_id, user_id, total_rows) values ($1, $2, $3, $4)", [
          tenant.orgId,
          importId,
          tenant.userId,
          read.rows.length,
        ]),
      ]);

      // Every message carries the tenant envelope; the consumer re-checks it.
      const envelope = newEnvelope(tenant);
      const messages = toBatches(read.rows, BATCH_SIZE).map(
        (rows): MessageSendRequest<ImportMessage> => ({ body: { envelope, importId, rows } }),
      );
      // sendBatch takes up to 100 messages at a time.
      for (let i = 0; i < messages.length; i += 100) {
        await env.ORDER_IMPORTS.sendBatch(messages.slice(i, i + 100));
      }

      return {
        content: [
          {
            type: "text",
            text: `Import ${importId} started: ${read.rows.length} row(s) in ${messages.length} background job(s). Call get_import_status with this id to follow it.`,
          },
        ],
        structuredContent: { importId, totalRows: read.rows.length, batches: messages.length },
      };
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Get import status",
      description:
        "Check a bulk order import started by the signed-in user: rows done, rows failed with reasons (a sample), and whether it has finished. Call it again until finished is true. Without an import id it reports the user's most recent import. Only the user's own imports are visible.",
      inputSchema: z.object({
        importId: z.string().uuid().optional().describe("The id returned by bulk_import_orders."),
      }),
      outputSchema: statusShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ importId }) => {
      // Own imports only: the user filter is on top of the company boundary.
      const [rows] = await forTenant<[ImportRecord[]]>(env, tenant, (tx) => [
        tx.query(
          `select import_id, status, total_rows, rows_done, rows_failed, refused_reason, created_at::text
             from sales.imports
            where org_id = $1 and user_id = $2 and ($3::text is null or import_id = $3)
            order by created_at desc limit 1`,
          [tenant.orgId, tenant.userId, importId ?? null],
        ),
      ]);

      // The same message whether the import is missing or someone else's.
      const record = rows[0];
      if (!record) {
        return { content: [{ type: "text", text: "No import found. Start one with bulk_import_orders." }], isError: true };
      }

      const [failureRows] = await forTenant<[{ row_number: number; error: string }[]]>(env, tenant, (tx) => [
        tx.query(
          `select row_number, error from sales.import_rows
            where org_id = $1 and import_id = $2 and status = 'failed'
            order by row_number limit ${MAX_LISTED_FAILURES}`,
          [tenant.orgId, record.import_id],
        ),
      ]);
      const failures = failureRows;
      const finished = record.status === "done" || record.status === "refused";
      const result = {
        importId: record.import_id,
        status: record.status,
        totalRows: Number(record.total_rows),
        rowsDone: Number(record.rows_done),
        rowsFailed: Number(record.rows_failed),
        finished,
        refusedReason: record.refused_reason,
        failures: failures.map((f) => ({ row: Number(f.row_number), reason: f.error })),
        moreFailures: Math.max(0, Number(record.rows_failed) - failures.length),
      };

      const lines = [
        `Import ${result.importId}: ${result.status}. ${result.rowsDone} done, ${result.rowsFailed} failed of ${result.totalRows}.`,
        ...(result.refusedReason ? [`Refused: ${result.refusedReason}`] : []),
        ...result.failures.map((f) => `- row ${f.row}: ${f.reason}`),
        ...(result.moreFailures > 0 ? [`…and ${result.moreFailures} more failed row(s).`] : []),
        ...(finished ? [] : ["Not finished yet; check again in a few seconds."]),
      ];
      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: result };
    },
  );
}
