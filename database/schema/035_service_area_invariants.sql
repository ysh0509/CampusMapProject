begin;

set search_path = campus_flow, public;

create trigger service_areas_updated_at before update on service_areas
for each row execute function set_updated_at();

commit;
