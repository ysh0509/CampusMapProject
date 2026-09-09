begin;

set search_path = campus_flow, public;

create type candidate_status as enum ('CANDIDATE', 'APPROVED', 'REJECTED', 'MODIFIED', 'ARCHIVED');
create type candidate_entity_kind as enum ('NODE', 'EDGE', 'BUILDING', 'FLOOR_PLAN_FEATURE');
create type job_status as enum ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED');
create type restriction_status as enum ('OPEN', 'RESTRICTED', 'CLOSED');
create type admin_role as enum ('VIEWER', 'EDITOR', 'APPROVER', 'SUPER_ADMIN');

create table generator_versions (
  id uuid primary key default gen_random_uuid(),
  generator_key text not null,
  version text not null,
  algorithm text not null,
  feature_schema jsonb not null,
  parameters jsonb not null,
  released_at timestamptz not null default now(),
  retired_at timestamptz,
  unique (generator_key, version)
);

create table processing_jobs (
  id uuid primary key default gen_random_uuid(),
  job_type text not null,
  status job_status not null default 'QUEUED',
  generator_version_id uuid references generator_versions(id) on delete restrict,
  input_version text,
  input_payload jsonb not null default '{}'::jsonb,
  output_summary jsonb not null default '{}'::jsonb,
  error_code text,
  error_message text,
  requested_by uuid,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'FAILED' and error_code is not null) or status <> 'FAILED'),
  check (completed_at is null or started_at is not null)
);

create table candidates (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references campuses(id) on delete restrict,
  entity_kind candidate_entity_kind not null,
  status candidate_status not null default 'CANDIDATE',
  generator_version_id uuid not null references generator_versions(id) on delete restrict,
  processing_job_id uuid references processing_jobs(id) on delete restrict,
  candidate_score double precision not null check (candidate_score between 0 and 1),
  feature_set jsonb not null,
  original_geometry geometry,
  final_geometry geometry,
  original_payload jsonb not null,
  final_payload jsonb,
  promoted_node_id uuid references routing_nodes(id) on delete restrict,
  promoted_edge_id uuid references routing_edges(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'CANDIDATE' and final_geometry is null and final_payload is null and promoted_node_id is null and promoted_edge_id is null)
      or status <> 'CANDIDATE'),
  check (not (promoted_node_id is not null and promoted_edge_id is not null))
);

create table candidate_decisions (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references candidates(id) on delete restrict,
  decision candidate_status not null check (decision in ('APPROVED', 'REJECTED', 'MODIFIED', 'ARCHIVED')),
  original_geometry geometry,
  final_geometry geometry,
  original_payload jsonb not null,
  final_payload jsonb,
  reason text,
  decided_by uuid not null,
  decision_timestamp timestamptz not null default now(),
  generator_version_id uuid not null references generator_versions(id) on delete restrict
);

create index candidates_review_queue_idx on candidates (campus_id, entity_kind, status, candidate_score desc);
create index candidate_decisions_candidate_idx on candidate_decisions (candidate_id, decision_timestamp);

create table congestion_observations (
  id bigint generated always as identity primary key,
  edge_id uuid not null references routing_edges(id) on delete restrict,
  observed_at timestamptz not null,
  congestion_level double precision not null check (congestion_level between 0 and 1),
  sample_count integer check (sample_count is null or sample_count >= 0),
  source text not null,
  confidence double precision check (confidence between 0 and 1),
  expires_at timestamptz,
  metadata jsonb not null default '{}'::jsonb
);

create table route_edge_state (
  edge_id uuid primary key references routing_edges(id) on delete restrict,
  restriction_status restriction_status not null default 'OPEN',
  congestion_cost double precision not null default 0 check (congestion_cost >= 0),
  dynamic_restriction_cost double precision not null default 0 check (dynamic_restriction_cost >= 0),
  reason text,
  effective_from timestamptz not null default now(),
  effective_until timestamptz,
  source_observation_id bigint references congestion_observations(id) on delete set null,
  version bigint not null default 1,
  updated_at timestamptz not null default now(),
  check (effective_until is null or effective_until > effective_from)
);

create index congestion_observations_edge_time_idx on congestion_observations (edge_id, observed_at desc);

create table data_versions (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references campuses(id) on delete restrict,
  domain text not null,
  version text not null,
  status text not null check (status in ('DRAFT', 'ACTIVE', 'SUPERSEDED', 'ROLLED_BACK')),
  parent_version_id uuid references data_versions(id) on delete restrict,
  checksum_sha256 text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  unique (campus_id, domain, version)
);

create table admin_principals (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique,
  login_id citext not null unique,
  role admin_role not null default 'VIEWER',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table admin_principals is
  'Application authorization profile only. Password hashes remain in the authentication provider; plaintext passwords are never stored here.';

create table audit_events (
  id bigint generated always as identity primary key,
  actor_id uuid references admin_principals(id) on delete restrict,
  action text not null,
  target_type text not null,
  target_id text,
  risk_level text not null default 'LOW' check (risk_level in ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  approval_required boolean not null default false,
  before_state jsonb,
  after_state jsonb,
  reason text,
  occurred_at timestamptz not null default now()
);

create index audit_events_target_idx on audit_events (target_type, target_id, occurred_at desc);

commit;
