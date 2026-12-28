begin;
-- Preserve existing geometry checks and admit only explicitly measured
-- vertical connectors whose two approved endpoints lie on different floors.
do $$declare constraint_name text;begin
 select conname into constraint_name from pg_constraint where conrelid='campus_flow.routing_edges'::regclass and contype='c' and pg_get_constraintdef(oid) like '%TRANSFER%path_geometry IS NOT NULL%' and conname<>'routing_edges_geometry_or_vertical';
 if constraint_name is not null then execute format('alter table campus_flow.routing_edges drop constraint %I',constraint_name);end if;
 if not exists(select 1 from pg_constraint where conrelid='campus_flow.routing_edges'::regclass and conname='routing_edges_geometry_or_vertical') then
  alter table campus_flow.routing_edges add constraint routing_edges_geometry_or_vertical check (scope='TRANSFER' or path_geometry is not null or (scope='INDOOR' and kind in ('STAIRS','ELEVATOR','ESCALATOR') and source_path='[]'::jsonb and distance_m>0));
 end if;
end$$;
create or replace function campus_flow.validate_vertical_connector() returns trigger language plpgsql as $$
declare a campus_flow.routing_nodes%rowtype; b campus_flow.routing_nodes%rowtype;
begin
 if new.scope='INDOOR' and new.path_geometry is null then
  select * into a from campus_flow.routing_nodes where id=new.from_node_id;
  select * into b from campus_flow.routing_nodes where id=new.to_node_id;
  if a.id is null or b.id is null or a.scope<>'INDOOR' or b.scope<>'INDOOR' or a.building_id is null or a.building_id<>b.building_id or a.floor_id is null or b.floor_id is null or a.floor_id=b.floor_id or a.campus_id<>new.campus_id or b.campus_id<>new.campus_id or not a.is_active or not b.is_active then
   raise exception 'Vertical connector requires same-building, distinct-floor approved indoor endpoints' using errcode='23514';
  end if;
  if (new.kind='ELEVATOR' and (a.kind<>'ELEVATOR' or b.kind<>'ELEVATOR')) or (new.kind='STAIRS' and (a.kind<>'STAIR' or b.kind<>'STAIR')) then
   raise exception 'Vertical connector endpoint kinds do not match' using errcode='23514';
  end if;
 end if;
 return new;
end$$;
create or replace trigger routing_edges_vertical_guard before insert or update on campus_flow.routing_edges for each row execute function campus_flow.validate_vertical_connector();
commit;
