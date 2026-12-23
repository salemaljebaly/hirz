-- The rights of the two roles. A server applies this when it differs from what
-- the database has. `next` ends a transaction, and a part with {table} in it
-- runs for every table, so a new one cannot be left open by accident.

do $$
declare name text;
begin
  foreach name in array array['hirz_app', 'hirz_system'] loop
    if not exists (select from pg_roles where rolname = name) then
      execute format('create role %I nologin', name);
    end if;
    execute format('grant %I to current_user', name);
  end loop;
end $$;

create or replace function current_org() returns uuid language sql stable parallel safe
  as $$ select nullif(current_setting('hirz.org_id', true), '')::uuid $$;
grant usage on schema public to hirz_app, hirz_system;

-- next
do $$
declare
  tenant boolean := exists (
    select from pg_attribute where attrelid = 'public.{table}'::regclass and attname = 'org_id' and not attisdropped);
  condition text;
begin
  revoke all on public.{table} from hirz_app, hirz_system;
  grant select, insert, update, delete on public.{table} to hirz_app, hirz_system;
  alter table public.{table} enable row level security;
  drop policy if exists tenant on public.{table};
  drop policy if exists system on public.{table};
  create policy system on public.{table} to hirz_system using (true) with check (true);
  condition := case
    when tenant then 'org_id = (select current_org())'
    when '{table}' = 'organizations' then 'id = (select current_org())'
    when '{table}' = 'rate_limits' then 'true'
    else 'false'
  end;
  execute format('create policy tenant on public.{table} to hirz_app using (%s) with check (%s)', condition, condition);
  -- What happened stays. Retention is a job of the system role.
  if '{table}' = 'audit_events' then
    revoke update, delete on public.{table} from hirz_app;
    revoke update on public.{table} from hirz_system;
  end if;
  -- Whether an organisation is open is not for the organisation itself to say.
  if '{table}' = 'organizations' then
    revoke insert, update, delete on public.{table} from hirz_app;
    execute 'grant update (name, slug, time_zone, settings) on public.{table} to hirz_app';
  end if;
  -- What is paid and what is owed is written by the billing alone.
  if '{table}' in ('accounts', 'invoices', 'usage_days') then
    revoke insert, update, delete on public.{table} from hirz_app;
  end if;
end $$;
