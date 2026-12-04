-- 0008_pgvector_policies.sql : search by meaning, inside the same database and
-- under the same row-level security as every other business table.
--
-- policy_documents / policy_passages hold a company's sales policies, one passage
-- per rule, each with its document and line so an answer can cite where it came
-- from. products gets a description and an embedding of it. Every key starts with
-- org_id, and the policies are the same forced USING + WITH CHECK policies as
-- step 6, so a search can only ever see the signed-in company's rows.
--
-- Run it on EVERY tenant database: npm run db:migrate:all

create extension if not exists vector;

create table if not exists sales.policy_documents (
  org_id text not null,
  document_id text not null,
  title text not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, document_id)
);

create table if not exists sales.policy_passages (
  org_id text not null,
  document_id text not null,
  line integer not null check (line > 0),
  content text not null,
  -- bge-m3 on Workers AI returns 1,024 numbers; the column must match the model.
  embedding vector(1024) not null,
  primary key (org_id, document_id, line),
  foreign key (org_id, document_id) references sales.policy_documents (org_id, document_id) on delete cascade
);

alter table sales.products add column if not exists description text;
alter table sales.products add column if not exists description_embedding vector(1024);

do $$
declare
  t text;
begin
  for t in select unnest(array['policy_documents', 'policy_passages']) loop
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
    grant select, insert, update, delete on sales.policy_documents, sales.policy_passages to stockroom_app;
  end if;
end $$;

revoke truncate on sales.policy_documents, sales.policy_passages from public;
