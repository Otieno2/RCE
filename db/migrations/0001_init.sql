-- Refrigerant Compliance Engine — initial schema (spec section 5)
-- PostgreSQL 16. All timestamps timestamptz UTC. PKs are client-generated UUIDv7
-- for tenant-authored rows. Ledger tables are append-only (trigger + grants).

create type org_kind as enum ('owner','contractor','both');
create type relationship_status as enum ('invited','active','ended');
create type member_role as enum ('owner_admin','owner_viewer','contractor_admin','technician');
create type appliance_type as enum (
  'industrial_process_refrigeration','commercial_refrigeration',
  'comfort_cooling','refrigerated_transport','other');
create type appliance_status as enum ('active','mothballed','retired');
create type leak_calc_method as enum ('annualizing','rolling_average');
create type service_event_type as enum (
  'refrigerant_add','refrigerant_recover','leak_inspection','leak_repair',
  'verification_initial','verification_followup','charge_verification',
  'calc_method_change','ald_audit','mothball_start','mothball_end',
  'purge_destroyed','retirement','note');
create type leak_event_status as enum (
  'repair_due','verification_pending','plan_required','plan_active',
  'resolved_repaired','resolved_retired','resolved_relief','void');
create type deadline_kind as enum (
  'repair_due','initial_verification_due','followup_verification_due','inspection_due',
  'plan_due','retrofit_complete_due','relief_window_ends','extension_window_ends',
  'chronic_report_due','ald_audit_due');
create type report_type as enum (
  'chronic_leak','leak_repair_extension','retrofit_retirement_extension',
  'relief_from_plan');

create table organizations (
  id uuid primary key,
  kind org_kind not null,
  name text not null,
  legal_name text,
  contact_name text, contact_phone text, contact_email text,
  cdx_organization_id text,
  claimed_at timestamptz,
  created_at timestamptz not null default now()
);

create table service_relationships (
  id uuid primary key,
  owner_org_id uuid not null references organizations(id),
  contractor_org_id uuid not null references organizations(id),
  status relationship_status not null default 'invited',
  scope_site_ids uuid[],
  started_at timestamptz, ended_at timestamptz,
  created_at timestamptz not null default now(),
  unique (owner_org_id, contractor_org_id)
);

-- user_profiles.id references the auth provider's users table (Supabase Auth or OIDC).
create table user_profiles (
  id uuid primary key,
  full_name text not null,
  phone text,
  created_at timestamptz not null default now()
);

create table memberships (
  org_id uuid not null references organizations(id),
  user_id uuid not null references user_profiles(id),
  role member_role not null,
  active boolean not null default true,
  primary key (org_id, user_id)
);

create table technician_profiles (
  user_id uuid primary key references user_profiles(id),
  epa_608_cert_number text,
  epa_608_cert_type text,
  cert_verified_at timestamptz
);

create table devices (
  id uuid primary key,
  user_id uuid not null references user_profiles(id),
  platform text not null check (platform in ('ios','android')),
  app_version text, push_token text,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);

create table sites (
  id uuid primary key,
  owner_org_id uuid not null references organizations(id),
  name text not null,
  street text not null, city text not null, state char(2) not null, zip text not null,
  timezone text not null,
  cdx_organization_id text,
  contact_name text, contact_phone text, contact_email text,
  lat numeric(9,6), lng numeric(9,6),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table site_assignments (
  site_id uuid references sites(id),
  user_id uuid references user_profiles(id),
  primary key (site_id, user_id)
);

create table refrigerants (
  code text primary key,
  name text not null,
  is_blend boolean not null default false,
  components jsonb,
  gwp_ar4 numeric(10,1),
  contains_hfc boolean not null,
  is_ods boolean not null default false,
  ashrae_class text,
  active boolean not null default true
);

create table appliances (
  id uuid primary key,
  owner_org_id uuid not null references organizations(id),
  site_id uuid not null references sites(id),
  parent_appliance_id uuid references appliances(id),
  unique_description text not null,
  asset_tag text,
  location_note text,
  manufacturer text, model text, serial text,
  appliance_type appliance_type not null,
  subsector text,
  refrigerant_code text not null references refrigerants(code),
  full_charge_lbs numeric(10,2) not null check (full_charge_lbs > 0),
  full_charge_method text not null,
  leak_calc_method leak_calc_method not null,
  commissioned_on date,
  status appliance_status not null default 'active',
  has_ald boolean not null default false,
  ald_in_service_on date,
  coverage jsonb,
  nameplate_file_id uuid,
  created_by uuid references user_profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (site_id, unique_description)
);

create table appliance_charge_revisions (
  id uuid primary key,
  owner_org_id uuid not null,
  appliance_id uuid not null references appliances(id),
  full_charge_lbs numeric(10,2) not null check (full_charge_lbs > 0),
  method text not null,
  reason text not null,
  evidence_file_id uuid,
  effective_at timestamptz not null,
  recorded_by uuid not null references user_profiles(id),
  server_received_at timestamptz not null default now(),
  seq bigint generated always as identity
);

create table service_events (
  id uuid primary key,
  owner_org_id uuid not null,
  authored_org_id uuid not null,
  site_id uuid not null references sites(id),
  appliance_id uuid not null references appliances(id),
  event_type service_event_type not null,
  occurred_at timestamptz not null,
  recorded_by uuid not null references user_profiles(id),
  quantity_lbs numeric(10,2),
  quantity_input jsonb,
  cylinder_ref text,
  leak_event_id uuid,
  payload jsonb not null default '{}',
  source text not null default 'manual' check (source in ('manual','ble','ocr','import')),
  device_id uuid references devices(id),
  client_created_at timestamptz not null,
  server_received_at timestamptz not null default now(),
  clock_offset_ms integer,
  warnings text[] not null default '{}',
  amends_event_id uuid references service_events(id),
  amendment_kind text check (amendment_kind in ('correction','void')),
  ruleset_version_id uuid,
  seq bigint generated always as identity
);

create table leak_events (
  id uuid primary key,
  owner_org_id uuid not null, site_id uuid not null,
  appliance_id uuid not null references appliances(id),
  regime text not null default 'AIM_ER_R',
  trigger_event_id uuid not null references service_events(id),
  exceeded_at timestamptz not null,
  leak_rate_pct numeric(7,2) not null,
  calc_method leak_calc_method not null,
  threshold_pct numeric(5,2) not null,
  repair_window_days int not null,
  repair_due_at timestamptz not null,
  suspended_from timestamptz, suspended_to timestamptz,
  leak_locations text,
  status leak_event_status not null default 'repair_due',
  extension jsonb,
  plan_due_on date, plan_date date,
  completion_due_on date, relief_eligible_until date,
  closed_at timestamptz,
  ruleset_version_id uuid not null,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table leak_event_transitions (
  id uuid primary key default gen_random_uuid(),
  leak_event_id uuid not null references leak_events(id),
  from_status leak_event_status, to_status leak_event_status not null,
  caused_by_event_id uuid references service_events(id),
  rule_ref text, at timestamptz not null default now(),
  seq bigint generated always as identity
);

create table retrofit_plans (
  id uuid primary key,
  owner_org_id uuid not null,
  leak_event_id uuid not null references leak_events(id),
  appliance_id uuid not null references appliances(id),
  trigger_reason text not null check (trigger_reason in
    ('intend_retrofit_retire','failed_to_act','still_leaking_after_repairs')),
  triggered_on date not null,
  plan_due_on date not null,
  plan_date date,
  plan_type text check (plan_type in ('retrofit','retirement')),
  plan_file_id uuid,
  completion_due_on date,
  relief_eligible_until date,
  status text not null default 'plan_due' check (status in
    ('plan_due','active','relief_requested','extension_requested','completed','void')),
  completed_on date
);

create table deadlines (
  id uuid primary key,
  owner_org_id uuid not null, site_id uuid not null,
  appliance_id uuid not null references appliances(id),
  leak_event_id uuid references leak_events(id),
  kind deadline_kind not null,
  due_at timestamptz not null,
  status text not null default 'open' check (status in ('open','satisfied','waived','superseded')),
  satisfied_by_event_id uuid references service_events(id),
  rule_ref text not null,
  ruleset_version_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table regulatory_rulesets (
  id uuid primary key,
  regime text not null,
  version text not null,
  effective_from date not null,
  effective_to date,
  status text not null check (status in ('draft','approved','active','retired')),
  rules jsonb not null,
  rules_sha256 text not null,
  source_refs jsonb not null,
  approved_by uuid references user_profiles(id),
  approved_at timestamptz,
  notes text,
  unique (regime, version)
);

create table report_templates (
  id uuid primary key,
  report_type report_type not null,
  template_version text not null,
  storage_key text not null,
  field_map jsonb not null,
  effective_from date not null,
  effective_to date,
  unique (report_type, template_version)
);

create table compliance_reports (
  id uuid primary key,
  owner_org_id uuid not null,
  site_id uuid references sites(id),
  report_type report_type not null,
  reporting_year int not null,
  status text not null check (status in
    ('draft','needs_review','approved','exported','submitted','resubmit_needed','void')),
  payload jsonb,
  payload_hash text,
  export_file_id uuid,
  ruleset_version_id uuid not null,
  created_by uuid references user_profiles(id),
  approved_by uuid references user_profiles(id),
  approved_at timestamptz,
  hawk_submission jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table report_items (
  id uuid primary key,
  report_id uuid not null references compliance_reports(id),
  appliance_id uuid references appliances(id),
  leak_event_id uuid references leak_events(id),
  payload jsonb not null,
  seq bigint generated always as identity
);

create table files (
  id uuid primary key,
  owner_org_id uuid not null references organizations(id),
  kind text not null check (kind in
    ('nameplate_photo','repair_photo','plan_document',
     'report_export','report_attachment','hawk_confirmation','other')),
  storage_key text not null,
  sha256 text not null,
  mime_type text not null,
  size_bytes bigint not null,
  status text not null default 'pending_upload' check (status in ('pending_upload','available','quarantined')),
  captured_at timestamptz, uploaded_at timestamptz,
  captured_by uuid references user_profiles(id),
  geo_lat numeric(9,6), geo_lng numeric(9,6),
  created_at timestamptz not null default now()
);

create table ocr_extractions (
  id uuid primary key,
  owner_org_id uuid not null references organizations(id),
  file_id uuid not null references files(id),
  appliance_id uuid references appliances(id),
  engine text not null,
  raw_text text,
  fields jsonb not null,
  confirmed_fields jsonb,
  confirmed_by uuid references user_profiles(id),
  confirmed_at timestamptz,
  created_at timestamptz not null default now()
);

create table audit_log (
  id uuid primary key default gen_random_uuid(),
  owner_org_id uuid, actor_user_id uuid, actor_org_id uuid,
  action text not null, entity_type text not null, entity_id uuid,
  before_sha256 text, after_sha256 text, details jsonb,
  ip inet, device_id uuid,
  at timestamptz not null default now(),
  seq bigint generated always as identity
);
