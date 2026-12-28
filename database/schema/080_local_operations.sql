begin;
create schema if not exists campus_ops;
revoke all on schema campus_ops from public;
create table if not exists campus_ops.hardware (
 id uuid primary key default gen_random_uuid(), hardware_key text not null unique check(hardware_key ~ '^[A-Za-z0-9._-]{1,80}$'),
 network_address inet, target_node_id uuid references campus_flow.routing_nodes(id) on delete restrict,
 is_active boolean not null default false, created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
create table if not exists campus_ops.cameras (
 id uuid primary key default gen_random_uuid(),camera_key text not null unique check(camera_key ~ '^[A-Za-z0-9._-]{1,80}$'),
 name text not null,source_ref text,hardware_id uuid references campus_ops.hardware(id) on delete restrict,
 roi jsonb not null default '[]',is_active boolean not null default false,
 created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
create table if not exists campus_ops.camera_mappings (
 camera_id uuid primary key references campus_ops.cameras(id) on delete restrict,
 target_node_id uuid references campus_flow.routing_nodes(id) on delete restrict,
 target_edge_id uuid references campus_flow.routing_edges(id) on delete restrict,
 updated_at timestamptz not null default now(),check((target_node_id is not null)::int+(target_edge_id is not null)::int=1)
);
create table if not exists campus_ops.vision_controls (
 camera_id uuid primary key references campus_ops.cameras(id) on delete restrict,
 mode text not null check(mode in ('AUTO','MANUAL','LOCKED')),target_angle integer not null check(target_angle between 0 and 180),manual_buzzer boolean not null default false,
 updated_at timestamptz not null default now()
);
create table if not exists campus_ops.device_logs (
 id bigint generated always as identity primary key, hardware_id uuid not null references campus_ops.hardware(id) on delete restrict,
 event_key text not null,observed_at timestamptz not null,level text not null check(level in ('DEBUG','INFO','WARN','ERROR','CRITICAL')),category text not null,message text not null,
 received_at timestamptz not null default now(), unique(hardware_id,event_key)
);
create index if not exists device_logs_latest_idx on campus_ops.device_logs(observed_at desc,id desc);
create index if not exists device_logs_hardware_idx on campus_ops.device_logs(hardware_id,observed_at desc,id desc);
create table if not exists campus_ops.occupancy_events (
 id bigint generated always as identity primary key,camera_id uuid not null references campus_ops.cameras(id) on delete restrict,event_key text not null,
 target_node_id uuid references campus_flow.routing_nodes(id) on delete restrict,target_edge_id uuid references campus_flow.routing_edges(id) on delete restrict,
 observed_at timestamptz not null,people_count int not null check(people_count>=0),occupancy_ratio double precision not null check(occupancy_ratio between 0 and 1),
 source_kind text not null check(source_kind in ('OPERATOR_IMPORT','SYNTHETIC_TEST')),received_at timestamptz not null default now(),
 check((target_node_id is not null)::int+(target_edge_id is not null)::int=1),unique(camera_id,event_key)
);
create index if not exists occupancy_camera_latest_idx on campus_ops.occupancy_events(camera_id,observed_at desc,id desc);
create index if not exists occupancy_edge_latest_idx on campus_ops.occupancy_events(target_edge_id,observed_at desc,id desc) where target_edge_id is not null;
create table if not exists campus_ops.firmware_artifacts (
 id uuid primary key default gen_random_uuid(),version text not null unique,sha256 text not null unique check(sha256 ~ '^[a-f0-9]{64}$'),
 object_key text not null,size_bytes int not null check(size_bytes between 1 and 16777216), description text not null,
 state text not null default 'STAGED' check(state='STAGED'),uploaded_by uuid not null references campus_flow.admin_principals(id) on delete restrict,created_at timestamptz not null default now()
);
create or replace trigger device_logs_append_only before update or delete on campus_ops.device_logs for each row execute function campus_flow.reject_history_mutation();
create or replace trigger occupancy_events_append_only before update or delete on campus_ops.occupancy_events for each row execute function campus_flow.reject_history_mutation();
create or replace trigger firmware_artifacts_append_only before update or delete on campus_ops.firmware_artifacts for each row execute function campus_flow.reject_history_mutation();
revoke all on all tables in schema campus_ops from public;
commit;
