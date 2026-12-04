-- 0014_events.sql : the event log and the webhook subscription index.
--
-- sales.events is an outbox: an event row is written in the SAME transaction as the
-- change it describes (an order), so an event exists if and only if the change does.
-- `seq` is the poll cursor. Clients read it with events/poll; the webhook queue
-- consumer reads it too.
--
-- sales.event_subscriptions is the routing index for webhook delivery (who wants
-- what, where). The signing secret is NOT here: it lives in the subscriber's own
-- UserState Durable Object.
--
-- Both tables are under the same forced row-level security as every business table.
-- Run on every tenant database (npm run db:migrate:all).

create table if not exists sales.events (
  org_id text not null,
  event_id text not null,
  seq bigint generated always as identity,
  name text not null,
  data jsonb not null,
  occurred_at timestamptz not null default now(),
  primary key (org_id, event_id)
);
create index if not exists events_org_seq on sales.events (org_id, seq);

create table if not exists sales.event_subscriptions (
  org_id text not null,
  subscription_id text not null,
  user_id text not null,
  name text not null,
  arguments jsonb not null default '{}'::jsonb,
  url text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (org_id, subscription_id)
);

do $$
declare
  t text;
begin
  for t in select unnest(array['events', 'event_subscriptions']) loop
    execute format('alter table sales.%I enable row level security', t);
    execute format('alter table sales.%I force row level security', t);
    execute format('drop policy if exists tenant_isolation on sales.%I', t);
    execute format(
      'create policy tenant_isolation on sales.%I for all to public using (org_id = current_setting(''app.tenant_id'', true)) with check (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'stockroom_app') then
    grant select, insert on sales.events to stockroom_app;
    grant select, insert, update, delete on sales.event_subscriptions to stockroom_app;
  end if;
end $$;

revoke truncate on sales.events, sales.event_subscriptions from public;