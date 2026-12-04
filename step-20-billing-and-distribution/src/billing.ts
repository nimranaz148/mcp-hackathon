import { env } from "cloudflare:workers";
import { forTenant } from "./db";
import { query } from "./db";
import { isLargeShare, PLANS, parseStripeEvent, decideEvent, verifyStripeSignature, type PlanId, type StripeEvent, type Usage } from "./billing-logic";
import { lookupRoute } from "./router";
import { tenantObjectName, type Tenant } from "./tenant";
import type { UserState } from "./user-state";

/**
 * Billing on the Worker side: metering, plan checks, Stripe Checkout and the Stripe webhook.
 *
 * Who decides what:
 *  - the SERVER decides whether a call is allowed (a plan check at the start of every tool
 *    call), never the model and never a widget;
 *  - payment happens on Stripe's own page, reached by a link: no card detail is ever
 *    typed into the chat or a widget;
 *  - a plan changes only when Stripe's signed webhook says so.
 */

/** The company's own object (org:<orgId>): its plan and this month's usage. */
export function companyState(orgId: string) {
  const ns = env.USER_STATE as DurableObjectNamespace<UserState>;
  return ns.get(ns.idFromName(tenantObjectName({ orgId, userId: "-" }, "company")));
}

export const UPGRADE_HINT = "Ask a company admin to upgrade with the upgrade_plan tool (it opens Stripe's Checkout page).";

/**
 * Counts `units` against the company's monthly allowance. Returns null to go ahead, or
 * an error result (a clear, recoverable message) when the limit is reached.
 */
export async function meter(tenant: Pick<Tenant, "orgId">, units: number) {
  const result = await companyState(tenant.orgId).useUnits(units);
  if (result.allowed) return null;
  return {
    content: [
      {
        type: "text" as const,
        text: `Plan limit reached: the ${PLANS[result.plan].name} plan includes ${result.limit} units a month and ${result.used} are used. Nothing was changed. ${UPGRADE_HINT}`,
      },
    ],
    structuredContent: { planLimitReached: true, plan: result.plan, used: result.used, limit: result.limit },
    isError: true,
  };
}

/** Does the company's CURRENT plan include this feature? Asked again at run time by queued work. */
export async function planAllows(orgId: string, feature: "imports" | "reports"): Promise<boolean> {
  return PLANS[await companyState(orgId).getPlan()][feature];
}

export const featureRefusal = (feature: "imports" | "reports") => ({
  content: [
    {
      type: "text" as const,
      text: `The company's plan does not include ${feature === "imports" ? "bulk imports" : "sales reports"}. Nothing was started. ${UPGRADE_HINT}`,
    },
  ],
  isError: true,
});

/** Is an action costing `units` a large share of what the company has left this month? */
export async function isLargeAction(orgId: string, units: number): Promise<{ large: boolean; used: number; limit: number }> {
  const usage = await companyState(orgId).getUsage();
  const asUsage: Usage = { month: usage.month, used: usage.used };
  return { large: isLargeShare(asUsage, PLANS[usage.plan], units, Date.now()), used: usage.used, limit: usage.limit };
}

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

const STRIPE_API = "https://api.stripe.com/v1";

function priceFor(plan: Exclude<PlanId, "free">): string {
  const price = plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_BUSINESS;
  if (!price || price.includes("TODO")) throw new Error(`STRIPE_PRICE_${plan.toUpperCase()} is not set. Create the price in Stripe (test mode) and put its id in wrangler.jsonc vars.`);
  return price;
}

/**
 * Creates a Stripe Checkout session for the signed-in company and records it in OUR
 * database (session id -> company, user, plan). The webhook later finds the company
 * from that record, never from anything the client sent or from fields the event itself carries.
 */
export async function createCheckoutSession(tenant: Tenant, plan: Exclude<PlanId, "free">): Promise<{ id: string; url: string }> {
  if (!env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY is not set. Set it with `wrangler secret put STRIPE_SECRET_KEY` (a TEST-mode key).");
  const base = env.BETTER_AUTH_URL.replace(/\/+$/, "");
  const body = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": priceFor(plan),
    "line_items[0][quantity]": "1",
    success_url: `${base}/billing/success`,
    cancel_url: `${base}/billing/cancelled`,
  });
  const response = await fetch(`${STRIPE_API}/checkout/sessions`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  const session = (await response.json()) as { id?: string; url?: string };
  if (!response.ok || !session.id || !session.url) throw new Error(`Stripe did not create the Checkout session (HTTP ${response.status}).`);

  await query(env, "insert into public.billing_links (session_id, org_id, user_id, plan_id) values ($1, $2, $3, $4)", [
    session.id,
    tenant.orgId,
    tenant.userId,
    plan,
  ]);
  return { id: session.id, url: session.url };
}

// ---------------------------------------------------------------------------
// The webhook
// ---------------------------------------------------------------------------

type Link = { org_id: string; plan_id: PlanId };

/** POST /stripe/webhook. Returns 400 for a bad signature, 200 once handled or ignored, 500 to make Stripe retry. */
export async function handleStripeWebhook(request: Request): Promise<Response> {
  const raw = await request.text();
  const ok = await verifyStripeSignature(raw, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET ?? "", Math.floor(Date.now() / 1000));
  if (!ok) return new Response("Invalid signature", { status: 400 });

  const event = parseStripeEvent(raw);
  if (!event) return new Response("Unreadable event", { status: 400 });

  try {
    const outcome = await applyEvent(event);
    console.log(JSON.stringify({ event: "stripe_event", type: event.type, id: event.id, outcome }));
    return new Response(outcome, { status: 200 });
  } catch (error) {
    console.error("stripe webhook failed; Stripe will retry", { id: event.id, error: String(error) });
    return new Response("Error", { status: 500 });
  }
}

async function applyEvent(event: StripeEvent): Promise<string> {
  const [processed] = await query<{ event_id: string }>(env, "select event_id from public.stripe_events where event_id = $1", [event.id]);

  // The company is found from OUR record of the session or subscription.
  const bySession = event.type === "checkout.session.completed";
  const [link] = event.object.id
    ? await query<Link>(
        env,
        `select org_id, plan_id from public.billing_links where ${bySession ? "session_id" : "subscription_id"} = $1`,
        [event.object.id],
      )
    : [];

  let current = 0;
  if (link) {
    const route = await lookupRoute(env, link.org_id);
    const [rows] = await forTenant<[{ event_created: string }[]]>(env, { orgId: link.org_id, dbBinding: route.dbBinding }, (tx) => [
      tx.query("select event_created::text from sales.company_plan where org_id = $1", [link.org_id]),
    ]);
    current = Number(rows[0]?.event_created ?? 0);
  }

  const decision = decideEvent(event, link ? { orgId: link.org_id, planOnSession: link.plan_id, currentEventCreated: current } : null, Boolean(processed));
  if (decision.action === "ignore") return `ignored: ${decision.reason}`;

  const route = await lookupRoute(env, link!.org_id);
  await forTenant(env, { orgId: link!.org_id, dbBinding: route.dbBinding }, (tx) => [
    tx.query(
      `insert into sales.company_plan (org_id, plan_id, event_created) values ($1, $2, $3)
       on conflict (org_id) do update set plan_id = excluded.plan_id, event_created = excluded.event_created, updated_at = now()`,
      [link!.org_id, decision.plan, event.created],
    ),
  ]);
  if (decision.subscriptionId) {
    await query(env, "update public.billing_links set subscription_id = $2, customer_id = $3 where session_id = $1", [
      event.object.id,
      decision.subscriptionId,
      decision.customerId ?? null,
    ]);
  }
  // The Durable Object is what every tool call checks, so it is updated last; if this
  // throws, Stripe retries and the steps above repeat harmlessly.
  await companyState(link!.org_id).setPlan(decision.plan);
  // Recorded LAST, so a failure above leaves the event unprocessed and Stripe retries it.
  await query(env, "insert into public.stripe_events (event_id) values ($1) on conflict do nothing", [event.id]);
  return `applied: ${decision.plan}`;
}