begin;
alter table campus_geo.floor_replacement_migrations
 add column if not exists area_mappings jsonb not null default '[]'::jsonb check(jsonb_typeof(area_mappings)='array');
commit;
