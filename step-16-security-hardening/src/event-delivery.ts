import { currentRole } from "./authority";
import { forTenant } from "./db";
import { EventMessageSchema, type EventMessage } from "./event-message";
import { isEventName, matchesArguments, parseSecret, signWebhook, webhookMessageId } from "./event-defs";
import { lookupRoute } from "./router";
import { tenantObjectName } from "./tenant";
import type { UserState } from "./user-state";

/**
 * Webhook delivery: the `sales-events` queue consumer.
 *
 * For one event it finds the company's webhook subscriptions, and for each one
 *  - re-checks that the subscriber is STILL a member of the company (a removed person
 *    must stop receiving the company's events, so their subscription is deleted),
 *  - signs the body (Standard Webhooks HMAC) with the secret from the subscriber's
 *    own Durable Object,
 *  - POSTs it with a short timeout and no redirects.
 * An event only ever reaches subscriptions of its own company: the lookup runs under
 * row-level security for the company in the message's envelope.
 *
 * Delivery is at-least-once. If any receiver fails the message is retried (then the
 * dead-letter queue), so a receiver may see an event twice; the webhook-id is the same
 * on every try, and the eventId is stable, so a receiver can drop the copy.
 */

type EventRow = { event_id: string; seq: string; name: string; data: Record<string, unknown>; occurred_at: string };
type SubRow = { subscription_id: string; user_id: string; arguments: Record<string, unknown>; url: string };

export async function handleEventBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const parsed = EventMessageSchema.safeParse(message.body);
    if (!parsed.success || !isEventName(parsed.data.name)) {
      console.error("sales-events: dropped a malformed message", { id: message.id });
      message.ack();
      continue;
    }
    try {
      const failed = await deliver(env, parsed.data);
      if (failed > 0) throw new Error(`${failed} webhook delivery(ies) failed`);
      message.ack();
    } catch (error) {
      console.error("sales-events: will retry", { id: message.id, attempts: message.attempts, error: String(error) });
      message.retry({ delaySeconds: Math.min(300, 15 * message.attempts) });
    }
  }
}

/** Delivers one event to every matching subscription. Returns how many failed. */
async function deliver(env: Env, message: EventMessage): Promise<number> {
  const { envelope, eventId, name } = message;
  const route = await lookupRoute(env, envelope.orgId);
  const tenant = { orgId: envelope.orgId, dbBinding: route.dbBinding };

  const [events, subs] = await forTenant<[EventRow[], SubRow[]]>(env, tenant, (tx) => [
    tx.query("select event_id, seq::text as seq, name, data, occurred_at::text as occurred_at from sales.events where org_id = $1 and event_id = $2", [
      envelope.orgId,
      eventId,
    ]),
    tx.query(
      "select subscription_id, user_id, arguments, url from sales.event_subscriptions where org_id = $1 and name = $2 and expires_at > now()",
      [envelope.orgId, name],
    ),
  ]);
  const event = events[0];
  if (!event) return 0; // nothing to deliver, and retrying will not create it

  let failed = 0;
  for (const sub of subs) {
    // Authority at run time: the subscriber must still be in the company, right now.
    if ((await currentRole(env, envelope.orgId, sub.user_id)) === null) {
      await forTenant(env, tenant, (tx) => [
        tx.query("delete from sales.event_subscriptions where org_id = $1 and subscription_id = $2", [envelope.orgId, sub.subscription_id]),
      ]);
      continue;
    }
    if (!matchesArguments(name as never, sub.arguments, event.data)) continue;

    const namespace = env.USER_STATE as DurableObjectNamespace<UserState>;
    const stub = namespace.get(namespace.idFromName(tenantObjectName({ orgId: envelope.orgId, userId: sub.user_id })));
    const secret = parseSecret(await stub.getSecret(sub.subscription_id));
    if (!secret) continue; // the subscription was removed meanwhile

    const body = JSON.stringify({
      eventId: event.event_id,
      name: event.name,
      timestamp: new Date(event.occurred_at).toISOString(),
      data: event.data,
      cursor: String(event.seq),
    });
    const id = webhookMessageId(event.event_id, sub.subscription_id);
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      const response = await fetch(sub.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": id,
          "webhook-timestamp": String(timestamp),
          "webhook-signature": await signWebhook(secret, id, timestamp, body),
          "x-mcp-subscription-id": sub.subscription_id,
        },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      if (response.status === 410) {
        // The receiver says it is gone for good: stop sending.
        await forTenant(env, tenant, (tx) => [
          tx.query("delete from sales.event_subscriptions where org_id = $1 and subscription_id = $2", [envelope.orgId, sub.subscription_id]),
        ]);
      } else if (!response.ok) {
        failed += 1;
      }
    } catch {
      failed += 1;
    }
  }
  return failed;
}