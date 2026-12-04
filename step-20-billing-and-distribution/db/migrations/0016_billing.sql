-- 0016_billing.sql : plans, each company's plan, and the links that let a Stripe webhook
-- find the company without trusting anything the client sent.
--
--  public.plans            the three plans (reference data, the same for everyone)
--  sales.company_plan      one row per company: its plan, under forced RLS
--  public.billing_links    Checkout session / subscription -> company, written by the SERVER
--                          when it creates a Checkout session for a signed-in admin
--  public.stripe_events    event ids already processed (each event is applied once)
--
-- billing_links and stripe_events are deliberately NOT under row-level security: the
-- Stripe webhook has no signed-in user and must look a company up by Stripe's own
-- session or subscription id. They are only ever read by that id, after the webhook's
-- signature has been verified, and no tool reads them. They hold no business data.
-- Run on every tenant database (npm run db:migrate:all).

create table if not exists public.plans (
  plan_id text primary key check (plan_id in ('free', 'pro', 'business')),
  name text not null,
  monthly_units integer not null check (monthly_units > 0),
  imports boolean not null,
  reports boolean not null,
  price_cents integer not null check (price_cents >= 0)
);

insert into public.plans (plan_id, name, monthly_units, imports, reports, price_cents) values
  ('free', 'Free', 200, false, false, 0),
  ('pro', 'Pro', 5000, true, true, 4900),
  ('business', 'Business', 50000, true, true, 19900)
on conflict (plan_id) do update set
  name = excluded.name, monthly_units = excluded.monthly_units,
  imports = excluded.imports, reports = excluded.reports, price_cents = excluded.price_cents;

create table if not exists sales.company_plan (
  org_id text primary key,
  plan_id text not null references public.plans (plan_id) default 'free',
  status text not null default 'active',
  -- Stripe's `created` (seconds) of the newest event applied: an older event never undoes a newer one.
  event_created bigint not null default 0,
  updated_at timestamptz not null default now()
);

alter table sales.company_plan enable row level security;
alter table sales.company_plan force row level security;
drop policy if exists tenant_isolation on sales.company_plan;
create policy tenant_isolation on sales.company_plan for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

create table if not exists public.billing_links (
  session_id text primary key,
  org_id text not null,
  user_id text not null,
  plan_id text not null references public.plans (plan_id),
  customer_id text,
  subscription_id text,
  created_at timestamptz not null default now()
);
create index if not exists billing_links_subscription on public.billing_links (subscription_id);

create table if not exists public.stripe_events (
  event_id text primary key,
  processed_at timestamptz not null default now()
);

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'stockroom_app') then
    grant select on public.plans to stockroom_app;
    grant select, insert, update on sales.company_plan to stockroom_app;
    grant select, insert, update on public.billing_links to stockroom_app;
    grant select, insert on public.stripe_events to stockroom_app;
  end if;
end $$;

revoke truncate on public.plans, sales.company_plan, public.billing_links, public.stripe_events from public;