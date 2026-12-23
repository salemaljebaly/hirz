-- Runs after every migration and may run again at any time. It covers every
-- table, so a new one cannot be left open by accident.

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

do $$
declare
  item record;
  condition text;
begin
  grant usage on schema public to hirz_app, hirz_system;
  for item in
    select c.oid, c.relname,
      exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped) as tenant
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    execute format('revoke all on public.%I from hirz_app, hirz_system', item.relname);
    execute format('grant select, insert, update, delete on public.%I to hirz_app, hirz_system', item.relname);
    execute format('alter table public.%I enable row level security', item.relname);
    execute format('drop policy if exists tenant on public.%I', item.relname);
    execute format('drop policy if exists system on public.%I', item.relname);
    execute format('create policy system on public.%I to hirz_system using (true) with check (true)', item.relname);
    condition := case
      when item.tenant then 'org_id = (select current_org())'
      when item.relname = 'organizations' then 'id = (select current_org())'
      when item.relname = 'rate_limits' then 'true'
      else 'false'
    end;
    execute format('create policy tenant on public.%I to hirz_app using (%s) with check (%s)', item.relname, condition, condition);
  end loop;
  -- What happened stays. Retention is a job of the system role.
  revoke update, delete on public.audit_events from hirz_app;
  revoke update on public.audit_events from hirz_system;
  -- Whether an organisation is open is not for the organisation itself to say.
  revoke insert, update, delete on public.organizations from hirz_app;
  grant update (name, slug, time_zone, settings) on public.organizations to hirz_app;
  -- What is paid and what is owed is written by the billing alone.
  revoke insert, update, delete on public.accounts, public.invoices, public.usage_days from hirz_app;
end $$;
