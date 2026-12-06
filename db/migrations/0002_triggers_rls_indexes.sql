-- Append-only enforcement, row-level security, and indexes (spec sections 5.7-5.9).

create function forbid_mutation() returns trigger language plpgsql as $$
begin raise exception '% is append-only', tg_table_name; end $$;

create trigger service_events_append_only before update or delete on service_events
  for each row execute function forbid_mutation();
create trigger charge_revisions_append_only before update or delete on appliance_charge_revisions
  for each row execute function forbid_mutation();
create trigger leak_transitions_append_only before update or delete on leak_event_transitions
  for each row execute function forbid_mutation();
create trigger audit_log_append_only before update or delete on audit_log
  for each row execute function forbid_mutation();

-- auth.uid() is provided by the auth provider (Supabase Auth). With an external
-- OIDC provider, set a request-scoped GUC (app.current_user) per connection or
-- transaction; this wrapper reads it so the policies work without Supabase.
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('app.current_user', true), '')::uuid
$$;

create function auth_org_ids() returns uuid[] language sql stable as $$
  select coalesce(array_agg(org_id), '{}'::uuid[]) from memberships
  where user_id = auth.uid() and active
$$;

create function has_site_access(p_site uuid) returns boolean language sql stable as $$
  select exists (
    select 1 from sites s
    where s.id = p_site and (
      s.owner_org_id = any(auth_org_ids())
      or exists (
        select 1 from service_relationships sr
        where sr.owner_org_id = s.owner_org_id
          and sr.contractor_org_id = any(auth_org_ids())
          and sr.status = 'active'
          and (sr.scope_site_ids is null or s.id = any(sr.scope_site_ids))))
  )
$$;

alter table sites enable row level security;
create policy sites_read on sites for select using (has_site_access(id));

alter table appliances enable row level security;
create policy appliances_read on appliances for select using (has_site_access(site_id));

alter table service_events enable row level security;
create policy events_read on service_events for select using (has_site_access(site_id));
create policy events_read_authored on service_events for select
  using (authored_org_id = any(auth_org_ids()));
create policy events_insert on service_events for insert
  with check (authored_org_id = any(auth_org_ids()) and has_site_access(site_id));

-- The same pattern applies to every tenant table. Technician access is further
-- narrowed through site_assignments. The application database role carries no
-- UPDATE or DELETE grant on ledger tables, in addition to the triggers.

create index service_events_appliance_time on service_events (appliance_id, occurred_at);
create index service_events_org_seq on service_events (owner_org_id, seq);
create index leak_events_open on leak_events (owner_org_id, status) where closed_at is null;
create index deadlines_due on deadlines (owner_org_id, due_at) where status = 'open';
create index reports_org_year on compliance_reports (owner_org_id, reporting_year, report_type);
create unique index deadlines_open_uq on deadlines
  (appliance_id, kind, coalesce(leak_event_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'open';
