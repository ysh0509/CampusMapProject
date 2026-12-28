begin;
alter table campus_geo.floor_replacement_migrations
 add column if not exists operations_mappings jsonb not null default '{}'::jsonb check(jsonb_typeof(operations_mappings)='object');
commit;
