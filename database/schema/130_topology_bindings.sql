begin;
-- Explicit coordinate-plan references. Preserve legacy JSON as historical
-- evidence; never guess a plan for data without an exact, same-floor binding.
alter table campus_flow.routing_nodes add column if not exists floor_plan_id uuid references campus_flow.floor_plans(id) on delete restrict;
alter table campus_flow.routing_edges add column if not exists from_floor_plan_id uuid references campus_flow.floor_plans(id) on delete restrict;
alter table campus_flow.routing_edges add column if not exists to_floor_plan_id uuid references campus_flow.floor_plans(id) on delete restrict;
update campus_flow.routing_nodes n set floor_plan_id=p.id from campus_flow.floor_plans p
 where n.floor_plan_id is null and n.scope='INDOOR' and n.coordinate_space='FLOOR_IMAGE' and p.floor_id=n.floor_id and p.id::text=n.source_position->>'planId';
update campus_flow.routing_edges e set from_floor_plan_id=coalesce(e.from_floor_plan_id,a.floor_plan_id),to_floor_plan_id=coalesce(e.to_floor_plan_id,b.floor_plan_id)
 from campus_flow.routing_nodes a,campus_flow.routing_nodes b where a.id=e.from_node_id and b.id=e.to_node_id
 and ((e.from_floor_plan_id is null and a.floor_plan_id is not null) or (e.to_floor_plan_id is null and b.floor_plan_id is not null));
create index if not exists routing_nodes_plan_idx on campus_flow.routing_nodes(floor_plan_id) where floor_plan_id is not null;
create index if not exists routing_edges_plan_from_idx on campus_flow.routing_edges(from_floor_plan_id) where from_floor_plan_id is not null;
create index if not exists routing_edges_plan_to_idx on campus_flow.routing_edges(to_floor_plan_id) where to_floor_plan_id is not null;

create or replace function campus_flow.guard_parent_identity() returns trigger language plpgsql as $$
begin
 case tg_table_name
  when 'buildings' then if new.campus_id is distinct from old.campus_id then raise exception 'Building campus identity is immutable; reviewed migration required' using errcode='23514'; end if;
  when 'floors' then if new.building_id is distinct from old.building_id then raise exception 'Floor building identity is immutable' using errcode='23514'; end if;
  when 'spaces' then if new.floor_id is distinct from old.floor_id then raise exception 'Space floor identity is immutable' using errcode='23514'; end if;
  when 'service_areas' then if new.campus_id is distinct from old.campus_id then raise exception 'Service area campus identity is immutable' using errcode='23514'; end if;
  when 'floor_plans' then if new.floor_id is distinct from old.floor_id or new.version is distinct from old.version or new.checksum_sha256 is distinct from old.checksum_sha256 or new.pixel_width is distinct from old.pixel_width or new.pixel_height is distinct from old.pixel_height or new.object_key is distinct from old.object_key then raise exception 'Source plan geometry/version identity is immutable' using errcode='23514'; end if;
 end case;return new;
end$$;
create or replace trigger building_parent_identity before update on campus_flow.buildings for each row execute function campus_flow.guard_parent_identity();
create or replace trigger floor_parent_identity before update on campus_flow.floors for each row execute function campus_flow.guard_parent_identity();
create or replace trigger space_parent_identity before update on campus_flow.spaces for each row execute function campus_flow.guard_parent_identity();
create or replace trigger service_area_parent_identity before update on campus_flow.service_areas for each row execute function campus_flow.guard_parent_identity();
create or replace trigger plan_parent_identity before update on campus_flow.floor_plans for each row execute function campus_flow.guard_parent_identity();

create or replace function campus_flow.guard_node_binding() returns trigger language plpgsql as $$
declare building_campus uuid;floor_building uuid;space_floor uuid;plan_floor uuid;area_campus uuid;
begin
 -- Historical unresolved rows remain stored and unavailable to public routing.
 -- New or identity-changing rows must pass the exact binding checks.
 if tg_op='UPDATE' and new.campus_id is not distinct from old.campus_id and new.building_id is not distinct from old.building_id and new.floor_id is not distinct from old.floor_id and new.space_id is not distinct from old.space_id and new.service_area_id is not distinct from old.service_area_id and new.floor_plan_id is not distinct from old.floor_plan_id and new.scope is not distinct from old.scope and new.coordinate_space is not distinct from old.coordinate_space and st_equals(new.position,old.position) and new.is_active is not distinct from old.is_active then return new;end if;
 if tg_op='UPDATE' and (new.campus_id is distinct from old.campus_id or new.scope is distinct from old.scope or new.coordinate_space is distinct from old.coordinate_space or new.building_id is distinct from old.building_id or new.floor_id is distinct from old.floor_id or new.floor_plan_id is distinct from old.floor_plan_id) and exists(select 1 from campus_flow.routing_edges where from_node_id=old.id or to_node_id=old.id) then raise exception 'Connected node coordinate identity requires reviewed replacement' using errcode='23514';end if;
 if new.scope='OUTDOOR' then
  select campus_id into area_campus from campus_flow.service_areas where id=new.service_area_id;
  if area_campus is distinct from new.campus_id or new.floor_plan_id is not null or new.space_id is not null then raise exception 'Outdoor node service-area/campus or coordinate-plan mismatch' using errcode='23514';end if;
 elsif new.scope='INDOOR' then
  select campus_id into building_campus from campus_flow.buildings where id=new.building_id;
  select building_id into floor_building from campus_flow.floors where id=new.floor_id;
  if building_campus is distinct from new.campus_id or floor_building is distinct from new.building_id then raise exception 'Indoor node campus/building/floor mismatch' using errcode='23514';end if;
  if new.space_id is not null then select floor_id into space_floor from campus_flow.spaces where id=new.space_id;if space_floor is distinct from new.floor_id then raise exception 'Indoor space/floor mismatch' using errcode='23514';end if;end if;
  if new.coordinate_space='FLOOR_IMAGE' then
   if new.floor_plan_id is null then select id into new.floor_plan_id from campus_flow.floor_plans where id::text=new.source_position->>'planId' and floor_id=new.floor_id;end if;
   select floor_id into plan_floor from campus_flow.floor_plans where id=new.floor_plan_id;
   if plan_floor is distinct from new.floor_id or st_srid(new.position)<>0 then raise exception 'Indoor pixel node requires exact same-floor plan and SRID 0' using errcode='23514';end if;
  elsif new.floor_plan_id is not null then raise exception 'Metric node cannot carry pixel-plan binding' using errcode='23514';end if;
 else raise exception 'Transfer is an explicit edge/entrance, not a new routing node' using errcode='23514';end if;
 return new;
end$$;
create or replace trigger routing_node_binding_guard before insert or update on campus_flow.routing_nodes for each row execute function campus_flow.guard_node_binding();

create or replace function campus_flow.guard_edge_binding() returns trigger language plpgsql as $$
declare a campus_flow.routing_nodes%rowtype;b campus_flow.routing_nodes%rowtype;
begin
 if tg_op='UPDATE' and new.campus_id is not distinct from old.campus_id and new.from_node_id is not distinct from old.from_node_id and new.to_node_id is not distinct from old.to_node_id and new.scope is not distinct from old.scope and new.coordinate_space is not distinct from old.coordinate_space and new.from_floor_plan_id is not distinct from old.from_floor_plan_id and new.to_floor_plan_id is not distinct from old.to_floor_plan_id and new.path_geometry is not distinct from old.path_geometry and new.is_active is not distinct from old.is_active then return new;end if;
 select * into a from campus_flow.routing_nodes where id=new.from_node_id for share;
 select * into b from campus_flow.routing_nodes where id=new.to_node_id for share;
 if a.id is null or b.id is null or a.campus_id is distinct from new.campus_id or b.campus_id is distinct from new.campus_id then raise exception 'Edge endpoints must share the edge campus' using errcode='23514';end if;
 if new.from_floor_plan_id is null then new.from_floor_plan_id=a.floor_plan_id;end if;
 if new.to_floor_plan_id is null then new.to_floor_plan_id=b.floor_plan_id;end if;
 if new.from_floor_plan_id is distinct from a.floor_plan_id or new.to_floor_plan_id is distinct from b.floor_plan_id then raise exception 'Edge endpoint plan references must match' using errcode='23514';end if;
 if new.scope='OUTDOOR' then
  if a.scope<>'OUTDOOR' or b.scope<>'OUTDOOR' or new.coordinate_space<>'WGS84' or st_srid(new.path_geometry)<>4326 or new.path_geometry is null then raise exception 'Outdoor edge coordinate/scope mismatch' using errcode='23514';end if;
  if not st_dwithin(st_startpoint(new.path_geometry)::geography,a.position::geography,1.5) or not st_dwithin(st_endpoint(new.path_geometry)::geography,b.position::geography,1.5) then raise exception 'Outdoor edge path endpoints differ from nodes' using errcode='23514';end if;
 elsif new.scope='INDOOR' then
  if a.scope<>'INDOOR' or b.scope<>'INDOOR' or a.building_id is distinct from b.building_id or a.coordinate_space is distinct from b.coordinate_space or new.coordinate_space is distinct from a.coordinate_space then raise exception 'Indoor edge coordinate/building mismatch' using errcode='23514';end if;
  if new.coordinate_space='FLOOR_IMAGE' and (a.floor_plan_id is null or b.floor_plan_id is null) then raise exception 'Indoor edge needs explicitly bound coordinate plans' using errcode='23514';end if;
  if a.floor_id=b.floor_id then
   if a.floor_plan_id is distinct from b.floor_plan_id or new.path_geometry is null or st_srid(new.path_geometry)<>st_srid(a.position) then raise exception 'Same-floor path must use common geometry frame' using errcode='23514';end if;
   if not st_dwithin(st_startpoint(new.path_geometry),a.position,0.5) or not st_dwithin(st_endpoint(new.path_geometry),b.position,0.5) then raise exception 'Indoor path endpoints differ from nodes' using errcode='23514';end if;
  elsif new.path_geometry is not null then raise exception 'Cross-floor connector cannot invent shared planar geometry' using errcode='23514';end if;
 elsif new.scope='TRANSFER' then
  if not ((a.scope='INDOOR' and b.scope='OUTDOOR') or (a.scope='OUTDOOR' and b.scope='INDOOR')) or new.path_geometry is not null then raise exception 'Transfer requires one indoor and one outdoor node without invented shared coordinates' using errcode='23514';end if;
 else raise exception 'Invalid edge scope' using errcode='23514';end if;
 return new;
end$$;
create or replace trigger routing_edge_binding_guard before insert or update on campus_flow.routing_edges for each row execute function campus_flow.guard_edge_binding();
commit;
