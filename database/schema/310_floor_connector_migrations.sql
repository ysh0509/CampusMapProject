begin;
-- Explicit physical connector re-review is separate from same-plan geometry.
alter table campus_geo.floor_replacement_migrations
 add column if not exists connector_mappings jsonb not null default '[]'::jsonb check(jsonb_typeof(connector_mappings)='array'),
 add column if not exists entrance_mappings jsonb not null default '[]'::jsonb check(jsonb_typeof(entrance_mappings)='array');
commit;
