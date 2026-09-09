begin;

set search_path = campus_flow, public;

create table service_areas (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references campuses(id) on delete restrict,
  code text not null,
  name text not null,
  country_code char(2) not null default 'KR' check (country_code = upper(country_code)),
  administrative_level text not null default 'ADMINISTRATIVE_DONG'
    check (administrative_level = 'ADMINISTRATIVE_DONG'),
  timezone text not null default 'Asia/Seoul',
  boundary geometry(MultiPolygon, 4326),
  source_ref jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campus_id, code),
  unique (campus_id, name)
);

create index service_areas_boundary_gix on service_areas using gist (boundary);

alter table routing_nodes
  add column service_area_id uuid references service_areas(id) on delete restrict;

alter table routing_nodes
  drop constraint routing_nodes_check;

alter table routing_nodes
  add constraint routing_nodes_scope_location_check check (
    (scope = 'OUTDOOR'
      and building_id is null
      and floor_id is null
      and service_area_id is not null
      and coordinate_space = 'WGS84'
      and st_srid(position) = 4326)
    or (scope = 'INDOOR'
      and building_id is not null
      and floor_id is not null
      and service_area_id is null
      and coordinate_space in ('BUILDING_LOCAL', 'FLOOR_IMAGE'))
    or (scope = 'TRANSFER'
      and building_id is not null
      and service_area_id is null)
  );

create or replace function local_timestamp_to_utc(
  p_campus_id uuid,
  p_local_timestamp timestamp without time zone
)
returns timestamptz
language sql
stable
strict
as $$
  select p_local_timestamp at time zone c.timezone
  from campuses c
  where c.id = p_campus_id;
$$;

create or replace function utc_timestamp_to_local(
  p_campus_id uuid,
  p_utc_timestamp timestamptz
)
returns timestamp without time zone
language sql
stable
strict
as $$
  select p_utc_timestamp at time zone c.timezone
  from campuses c
  where c.id = p_campus_id;
$$;

comment on table service_areas is
  'Explicit outdoor routing scope. Dongguk Seoul is currently restricted to Pil-dong and Jangchung-dong.';
comment on function local_timestamp_to_utc(uuid, timestamp without time zone) is
  'Converts a campus-local user input timestamp into the UTC instant stored as timestamptz.';
comment on function utc_timestamp_to_local(uuid, timestamptz) is
  'Converts a stored UTC instant into the campus-local timestamp used for display.';

commit;
