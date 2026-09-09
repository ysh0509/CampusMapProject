begin;

set search_path = campus_flow, public;

create type coordinate_space as enum ('WGS84', 'BUILDING_LOCAL', 'FLOOR_IMAGE');
create type environment_scope as enum ('OUTDOOR', 'INDOOR', 'TRANSFER');
create type space_kind as enum ('ROOM', 'CORRIDOR', 'LOBBY', 'STAIRWELL', 'ELEVATOR_SHAFT', 'OTHER');
create type entrance_kind as enum ('BUILDING', 'ROOM', 'STAIR', 'ELEVATOR', 'OUTDOOR_TRANSFER');
create type node_kind as enum ('WAYPOINT', 'INTERSECTION', 'TURN', 'ENTRANCE', 'ROOM_DOOR', 'STAIR', 'ELEVATOR', 'RAMP', 'CROSSWALK');
create type edge_kind as enum ('WALK', 'STAIRS', 'ELEVATOR', 'ESCALATOR', 'RAMP', 'CROSSWALK', 'TRANSFER');
create type direction_kind as enum ('BIDIRECTIONAL', 'FORWARD');
create type source_kind as enum ('MANUAL', 'LEGACY', 'MAP', 'FLOOR_PLAN', 'VISION', 'MEASUREMENT');

create table campuses (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  timezone text not null default 'Asia/Seoul',
  boundary geometry(MultiPolygon, 4326),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table map_sources (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references campuses(id) on delete restrict,
  provider text not null,
  source_version text not null,
  imported_at timestamptz not null default now(),
  attribution text,
  metadata jsonb not null default '{}'::jsonb,
  unique (campus_id, provider, source_version)
);

create table buildings (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references campuses(id) on delete restrict,
  code text not null,
  name text not null,
  footprint geometry(MultiPolygon, 4326),
  source_kind source_kind not null default 'MANUAL',
  source_ref jsonb not null default '{}'::jsonb,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campus_id, code)
);

create table floors (
  id uuid primary key default gen_random_uuid(),
  building_id uuid not null references buildings(id) on delete restrict,
  floor_number integer not null,
  label text not null,
  elevation_m double precision,
  local_origin geometry(Point, 4326),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (building_id, floor_number)
);

create table spaces (
  id uuid primary key default gen_random_uuid(),
  floor_id uuid not null references floors(id) on delete restrict,
  code text not null,
  name text not null,
  kind space_kind not null,
  boundary_local geometry(Polygon),
  source_coordinates jsonb not null default '{}'::jsonb,
  source_kind source_kind not null default 'MANUAL',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (floor_id, code)
);

create table floor_plans (
  id uuid primary key default gen_random_uuid(),
  floor_id uuid not null references floors(id) on delete restrict,
  version integer not null,
  object_key text not null,
  media_type text not null check (media_type in ('image/png', 'image/jpeg')),
  pixel_width integer not null check (pixel_width > 0),
  pixel_height integer not null check (pixel_height > 0),
  checksum_sha256 text not null,
  is_current boolean not null default false,
  uploaded_by uuid,
  created_at timestamptz not null default now(),
  unique (floor_id, version),
  unique (checksum_sha256)
);

create unique index floor_plans_one_current_per_floor
  on floor_plans (floor_id) where is_current;

create table floor_plan_features (
  id uuid primary key default gen_random_uuid(),
  floor_plan_id uuid not null references floor_plans(id) on delete restrict,
  feature_type text not null check (feature_type in ('EXTERIOR_WALL', 'INTERIOR_WALL', 'CORRIDOR', 'ROOM', 'DOOR', 'STAIR', 'ELEVATOR', 'ENTRANCE', 'SPACE_BOUNDARY', 'COLUMN', 'CORE')),
  geometry_image geometry,
  confidence double precision check (confidence between 0 and 1),
  source_kind source_kind not null,
  approved_at timestamptz,
  approved_by uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table floor_alignments (
  id uuid primary key default gen_random_uuid(),
  floor_plan_id uuid not null references floor_plans(id) on delete restrict,
  reference_floor_plan_id uuid references floor_plans(id) on delete restrict,
  version integer not null,
  transform_matrix jsonb not null,
  method text not null,
  confidence double precision not null check (confidence between 0 and 1),
  approved_at timestamptz,
  approved_by uuid,
  created_at timestamptz not null default now(),
  unique (floor_plan_id, version),
  check (reference_floor_plan_id is null or reference_floor_plan_id <> floor_plan_id)
);

create table spatial_scales (
  id uuid primary key default gen_random_uuid(),
  floor_plan_id uuid not null references floor_plans(id) on delete restrict,
  version integer not null,
  scale_source text not null,
  pixels_per_metre double precision not null check (pixels_per_metre > 0),
  reference_measurement jsonb not null,
  confidence double precision not null check (confidence between 0 and 1),
  approved_at timestamptz,
  approved_by uuid,
  created_at timestamptz not null default now(),
  unique (floor_plan_id, version)
);

create table routing_nodes (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references campuses(id) on delete restrict,
  building_id uuid references buildings(id) on delete restrict,
  floor_id uuid references floors(id) on delete restrict,
  space_id uuid references spaces(id) on delete set null,
  code text not null,
  name text,
  scope environment_scope not null,
  kind node_kind not null,
  coordinate_space coordinate_space not null,
  position geometry(Point) not null,
  source_position jsonb not null,
  elevation_m double precision,
  accessible boolean not null default true,
  source_kind source_kind not null,
  source_version text,
  is_active boolean not null default true,
  approved_at timestamptz not null,
  approved_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campus_id, code),
  check ((scope = 'OUTDOOR' and building_id is null and floor_id is null and coordinate_space = 'WGS84' and st_srid(position) = 4326)
      or (scope = 'INDOOR' and building_id is not null and floor_id is not null and coordinate_space in ('BUILDING_LOCAL', 'FLOOR_IMAGE'))
      or (scope = 'TRANSFER' and building_id is not null))
);

create table entrances (
  id uuid primary key default gen_random_uuid(),
  building_id uuid not null references buildings(id) on delete restrict,
  floor_id uuid references floors(id) on delete restrict,
  space_id uuid references spaces(id) on delete set null,
  indoor_node_id uuid references routing_nodes(id) on delete restrict,
  outdoor_node_id uuid references routing_nodes(id) on delete restrict,
  kind entrance_kind not null,
  name text,
  accessible boolean not null default true,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (indoor_node_id is not null or outdoor_node_id is not null)
);

create table routing_edges (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references campuses(id) on delete restrict,
  from_node_id uuid not null references routing_nodes(id) on delete restrict,
  to_node_id uuid not null references routing_nodes(id) on delete restrict,
  scope environment_scope not null,
  kind edge_kind not null,
  direction direction_kind not null default 'BIDIRECTIONAL',
  coordinate_space coordinate_space not null,
  path_geometry geometry(LineString),
  source_path jsonb not null default '[]'::jsonb,
  distance_m double precision not null check (distance_m >= 0),
  base_cost double precision not null check (base_cost >= 0),
  slope_ratio double precision,
  walkable boolean not null default true,
  accessible boolean not null default true,
  has_stairs boolean not null default false,
  has_elevator boolean not null default false,
  has_escalator boolean not null default false,
  source_kind source_kind not null,
  source_version text,
  is_active boolean not null default true,
  approved_at timestamptz not null,
  approved_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (from_node_id <> to_node_id),
  check (scope = 'TRANSFER' or path_geometry is not null)
);

create index buildings_footprint_gix on buildings using gist (footprint);
create index spaces_boundary_gix on spaces using gist (boundary_local);
create index routing_nodes_position_gix on routing_nodes using gist (position);
create index routing_nodes_floor_idx on routing_nodes (floor_id) where floor_id is not null;
create index routing_edges_path_gix on routing_edges using gist (path_geometry);
create index routing_edges_from_idx on routing_edges (from_node_id) where is_active;
create index routing_edges_to_idx on routing_edges (to_node_id) where is_active;

commit;
