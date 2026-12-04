import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { confirmDestructive } from "./confirm";
import { forTenant } from "./db";
import { rateLimited } from "./rate-limit";
import { embed, thresholdFor } from "./embed";
import { DocumentError, MAX_DOCUMENT_CHARS, splitIntoPassages, toVectorLiteral } from "./retrieval";
import { isAdmin, type Tenant } from "./tenant";

/**
 * Search by meaning over the signed-in company's own passages.
 *
 * The question is embedded OUTSIDE the database transaction (a model call is slow
 * and must not hold a transaction open), then the nearest passages are read inside
 * `forTenant`, with the company set for that transaction from the verified token.
 * No tool here takes a company id, and row-level security means a bug in these
 * queries still could not return another company's passage.
 */

const TOP_K = 3;

type PassageRow = { document_id: string; title: string; line: number; content: string; similarity: number };
type ProductRow = {
  product_id: string;
  name: string;
  description: string;
  list_price: number;
  similarity: number;
};

export function registerSearchTools(server: McpServer, tenant: Tenant): void {
  // ---------------------------------------------------------------------
  // search_sales_policy
  // ---------------------------------------------------------------------
  server.registerTool(
    "search_sales_policy",
    {
      title: "Search sales policies",
      description:
        "Search the signed-in user's company sales policies (discounts, returns, credit terms and similar rules) by meaning, and return up to three matching rules, each with its document and line number. Use it before answering any question about what staff may or may not do. Always cite the document and line you use. If it returns abstained: true, say the policies do not cover the question and suggest asking a manager; do not answer from general knowledge.",
      inputSchema: z.object({
        question: z.string().min(3).max(500).describe("The question, in the user's own words."),
      }),
      outputSchema: z.object({
        passages: z.array(
          z.object({
            document: z.string().describe("The document id, for example discounts."),
            title: z.string().describe("The document's title."),
            line: z.number().describe("The line of the rule in the document."),
            text: z.string().describe("The rule itself."),
            similarity: z.number().describe("Cosine similarity, 0 to 1. Higher is closer."),
          }),
        ),
        abstained: z.boolean().describe("True when no rule was close enough to answer from."),
        message: z.string().optional().describe("Present when abstained: what to tell the user."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }) => {
      const [vector] = await embed(env, [question]);

      const result = await forTenant<PassageRow[][]>(env, tenant, (tx) => [
        tx.query(
          `select p.document_id, d.title, p.line, p.content,
                  (1 - (p.embedding <=> $2::vector))::float8 as similarity
             from sales.policy_passages p
             join sales.policy_documents d on d.org_id = p.org_id and d.document_id = p.document_id
            where p.org_id = $1
            order by p.embedding <=> $2::vector
            limit ${TOP_K}`,
          [tenant.orgId, toVectorLiteral(vector)],
        ),
      ]);
      const rows = result[0] ?? [];
      const threshold = thresholdFor(env);

      // Abstain when even the best passage is below the threshold: the closest
      // wrong rule is worse than no answer.
      if (rows.length === 0 || Number(rows[0].similarity) < threshold) {
        const message =
          "The company's policies do not cover this question. Tell the user that, and suggest they ask their manager. Do not answer from general knowledge.";
        return {
          content: [{ type: "text", text: message }],
          structuredContent: { passages: [], abstained: true, message },
        };
      }

      const passages = rows.map((r) => ({
        document: r.document_id,
        title: r.title,
        line: Number(r.line),
        text: r.content,
        similarity: Math.round(Number(r.similarity) * 1000) / 1000,
      }));
      return {
        content: [
          {
            type: "text",
            text:
              "Matching policy rules (cite the document and line you use):\n" +
              passages.map((p) => `- ${p.title} (${p.document}), line ${p.line}: ${p.text} [similarity ${p.similarity}]`).join("\n"),
          },
        ],
        structuredContent: { passages, abstained: false },
      };
    },
  );

  // ---------------------------------------------------------------------
  // find_products
  // ---------------------------------------------------------------------
  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find products in the signed-in user's company by what they are for, not by their exact name. Use it for requests like 'something for baking' or 'a bulk cooking staple'. Returns up to five products with their description and price; name the product ids in your answer so the user can order them.",
      inputSchema: z.object({
        need: z.string().min(3).max(300).describe("What the user is looking for, in their own words."),
      }),
      outputSchema: z.object({
        products: z.array(
          z.object({
            productId: z.string(),
            name: z.string(),
            description: z.string(),
            listPrice: z.number(),
            similarity: z.number(),
          }),
        ),
        count: z.number(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ need }) => {
      const [vector] = await embed(env, [need]);

      const result = await forTenant<ProductRow[][]>(env, tenant, (tx) => [
        tx.query(
          `select product_id, name, description, list_price::float8 as list_price,
                  (1 - (description_embedding <=> $2::vector))::float8 as similarity
             from sales.products
            where org_id = $1 and description_embedding is not null
            order by description_embedding <=> $2::vector
            limit 5`,
          [tenant.orgId, toVectorLiteral(vector)],
        ),
      ]);

      // Product descriptions are short, so their similarities run lower than a
      // policy rule's: half the policy threshold keeps clearly unrelated products out.
      const floor = thresholdFor(env) / 2;
      const products = (result[0] ?? [])
        .filter((r) => Number(r.similarity) >= floor)
        .map((r) => ({
          productId: r.product_id,
          name: r.name,
          description: r.description,
          listPrice: Number(r.list_price),
          similarity: Math.round(Number(r.similarity) * 1000) / 1000,
        }));

      return {
        content: [
          {
            type: "text",
            text:
              products.length === 0
                ? "No products matched that need."
                : `${products.length} product(s):\n` +
                  products.map((p) => `- ${p.productId} · ${p.name} · ${p.listPrice} · ${p.description}`).join("\n"),
          },
        ],
        structuredContent: { products, count: products.length },
      };
    },
  );

  // ---------------------------------------------------------------------
  // add_policy_document (admin only)
  // ---------------------------------------------------------------------
  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Add a sales policy document for the signed-in user's company, or replace the previous version of the same document. Admin only. Write one numbered rule per line, starting '1. ', '2. ' and so on; an optional first line '# Title' names it. Each rule becomes one searchable passage that cites its line number.",
      inputSchema: z.object({
        documentId: z
          .string()
          .regex(/^[a-z0-9][a-z0-9-]{0,59}$/, "Use lowercase letters, digits and hyphens, for example discounts.")
          .describe("A short name for the document. Using an existing name replaces that document."),
        content: z
          .string()
          .min(10)
          .max(MAX_DOCUMENT_CHARS)
          .describe("The document text, one numbered rule per line."),
        confirmationToken: z
          .string()
          .max(2000)
          .optional()
          .describe("Only for clients that cannot show a confirmation form: the token from the first call, sent back with the same arguments."),
      }),
      outputSchema: z.object({
        documentId: z.string(),
        title: z.string(),
        passages: z.number(),
        replaced: z.boolean().describe("True when an earlier version was replaced."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ documentId, content, confirmationToken }, ctx) => {
      // Every tool that changes something counts against the user's per-minute limit first.
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      if (!isAdmin(tenant)) {
        return {
          content: [
            {
              type: "text",
              text: "Forbidden (403): only company admins can add policy documents. You are a member of this company; ask an admin to do it.",
            },
          ],
          isError: true,
        };
      }

      let split;
      try {
        split = splitIntoPassages(content);
      } catch (error) {
        if (error instanceof DocumentError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }

      // Replacing an existing document discards its old rules, so that needs a confirmation.
      const [existing] = await forTenant<[{ document_id: string }[]]>(env, tenant, (tx) => [
        tx.query("select document_id from sales.policy_documents where org_id = $1 and document_id = $2", [tenant.orgId, documentId]),
      ]);
      if (existing.length > 0) {
        const confirmation = await confirmDestructive({
          server,
          ctx,
          tenant,
          tool: "add_policy_document",
          args: { documentId, content, confirmationToken },
          summary: `This replaces the existing "${documentId}" policy document. Its current rules are discarded.`,
          word: documentId,
        });
        if (confirmation) return confirmation;
      }

      const title = split.title ?? documentId;
      // Embed first, outside the transaction: if the model fails nothing changes.
      const vectors = await embed(
        env,
        split.passages.map((p) => p.content),
      );

      // Replace the old version and write the new one in a single transaction, so
      // a search never sees half of each.
      const result = await forTenant<{ rowCount?: number }[]>(env, tenant, (tx) => [
        tx.query("delete from sales.policy_passages where org_id = $1 and document_id = $2", [tenant.orgId, documentId]),
        tx.query("delete from sales.policy_documents where org_id = $1 and document_id = $2 returning document_id", [
          tenant.orgId,
          documentId,
        ]),
        tx.query("insert into sales.policy_documents (org_id, document_id, title) values ($1, $2, $3)", [
          tenant.orgId,
          documentId,
          title,
        ]),
        ...split.passages.map((p, i) =>
          tx.query(
            "insert into sales.policy_passages (org_id, document_id, line, content, embedding) values ($1, $2, $3, $4, $5::vector)",
            [tenant.orgId, documentId, p.line, p.content, toVectorLiteral(vectors[i])],
          ),
        ),
      ]);
      const replaced = Array.isArray(result[1]) && (result[1] as unknown[]).length > 0;

      return {
        content: [
          {
            type: "text",
            text: `${replaced ? "Replaced" : "Added"} "${title}" (${documentId}) with ${split.passages.length} searchable rule(s).`,
          },
        ],
        structuredContent: { documentId, title, passages: split.passages.length, replaced },
      };
    },
  );
}
