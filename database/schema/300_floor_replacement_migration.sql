begin;
create table if not exists campus_geo.floor_replacement_migrations(
 id uuid primary key default gen_random_uuid(),
 replacement_id uuid not null unique references campus_geo.floor_plan_replacements(id) on delete restrict,
 source_graph_sha256 text not null check(source_graph_sha256~'^[a-f0-9]{64}$'),
 scale_id uuid not null references campus_flow.spatial_scales(id) on delete restrict,
 node_mappings jsonb not null check(jsonb_typeof(node_mappings)='array'),
 edge_mappings jsonb not null check(jsonb_typeof(edge_mappings)='array'),
 reviewer_id uuid not null,reason text not null check(length(reason) between 1 and 500),
 created_at timestamptz not null default now()
);
create or replace trigger floor_migration_immutable before update or delete on campus_geo.floor_replacement_migrations for each row execute function campus_flow.reject_history_mutation();
revoke all on campus_geo.floor_replacement_migrations from public;
commit;
