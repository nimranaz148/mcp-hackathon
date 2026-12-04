import { z } from "zod";
import { TenantEnvelopeSchema } from "./tenant";

/** What travels on the `sales-events` queue: which event to deliver, for which company. */
export const EventMessageSchema = z.object({
  envelope: TenantEnvelopeSchema,
  eventId: z.string().min(1),
  name: z.string().min(1),
});
export type EventMessage = z.infer<typeof EventMessageSchema>;