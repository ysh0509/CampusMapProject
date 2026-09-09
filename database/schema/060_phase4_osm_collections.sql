begin;

set search_path = campus_flow, public;

create table map_source_paths (
  id uuid primary key default gen_random_uuid(),
  map_source_id uuid not null references map_sources(id) on delete restrict,
  external_id text not null,
  path_kind text not null,
  path_geometry geometry(LineString, 4326) not null,
  tags jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (map_source_id, external_id)
);

create index map_source_paths_source_idx on map_source_paths (map_source_id);
create index map_source_paths_geometry_gix on map_source_paths using gist (path_geometry);

comment on table map_source_paths is
  'Append-only normalized path geometries collected for a specific map_sources import version.';

commit;
