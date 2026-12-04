import { z } from "zod";
import { TenantEnvelopeSchema } from "./tenant";

/**
 * What travels on the `order-imports` queue. Every message carries the tenant
 * envelope (company, user, request id): the consumer runs later, with no request
 * and no token, so the envelope is its only record of whom it works for. It does
 * not trust it blindly: it re-checks the import and the user's membership first.
 */
export const ImportMessageSchema = z.object({
  envelope: TenantEnvelopeSchema,
  importId: z.string().min(1),
  rows: z.array(z.object({ rowNumber: z.number().int().positive(), cells: z.array(z.string()) })).min(1),
});
export type ImportMessage = z.infer<typeof ImportMessageSchema>;