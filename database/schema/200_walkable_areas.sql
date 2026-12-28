begin;
-- Approved walkable-space geometry, portals, and separately reviewed status;
-- no persisted all-pairs routes or inferred public access.
create table if not exists campus_geo.walkable_areas(
 id uuid primary key default gen_random_uuid(),reconstruction_id uuid not null references campus_geo.floor_reconstructions(id) on delete restrict,
 scale_id uuid not null references campus_flow.spatial_scales(id) on delete restrict,
 source_feature_ordinal integer, name text not null check(length(name) between 1 and 100),
 polygon geometry(Polygon,0) not null check(st_isvalid(polygon) and st_area(polygon)>1 and st_npoints(polygon)<=128),
 reviewed_by uuid not null,reason text not null,created_at timestamptz not null default now(),
 foreign key(reconstruction_id,source_feature_ordinal) references campus_geo.floor_vector_features(reconstruction_id,ordinal)
);
create table if not exists campus_geo.walkable_area_portals(
 area_id uuid not null references campus_geo.walkable_areas(id) on delete restrict,node_id uuid not null references campus_flow.routing_nodes(id) on delete restrict,
 primary key(area_id,node_id)
);
create table if not exists campus_geo.walkable_area_reviews(
 id bigint generated always as identity primary key,area_id uuid not null references campus_geo.walkable_areas(id) on delete restrict,
 state text not null check(state in('OPEN','CLOSED')),congestion double precision not null default 0 check(congestion between 0 and 1),
 reviewer_id uuid not null,reason text not null,reviewed_at timestamptz not null default now()
);
create index if not exists walkable_area_latest_idx on campus_geo.walkable_area_reviews(area_id,id desc);
create or replace view campus_geo.current_walkable_area_reviews as select distinct on(area_id) * from campus_geo.walkable_area_reviews order by area_id,id desc;
create or replace function campus_geo.guard_walkable_area() returns trigger language plpgsql as $$
declare r record;f record;
begin
 select rec.*,s.pixels_per_metre into r from campus_geo.floor_reconstructions rec join campus_flow.spatial_scales s on s.id=new.scale_id and s.reconstruction_id=rec.id and s.floor_plan_id=rec.source_plan_id and s.approved_at is not null and s.approved_by is not null where rec.id=new.reconstruction_id and rec.status='APPROVED' and rec.is_active;
 if not found or not st_coveredby(new.polygon,st_makeenvelope(0,0,r.width,r.height,0)) then raise exception 'Walkable area requires active reconstruction and approved physical scale' using errcode='23514';end if;
 if new.source_feature_ordinal is not null then
  select kind,geometry into f from campus_geo.floor_vector_features where reconstruction_id=new.reconstruction_id and ordinal=new.source_feature_ordinal;
  if not found or f.kind not in('ROOM_BOUNDARY','CORRIDOR') or not st_isvalid(f.geometry) or geometrytype(f.geometry)<>'POLYGON' or not st_coveredby(new.polygon,f.geometry) then raise exception 'Area exceeds observed source space' using errcode='23514';end if;
 end if;
 return new;
end$$;
create or replace trigger walkable_area_geometry_guard before insert on campus_geo.walkable_areas for each row execute function campus_geo.guard_walkable_area();
create or replace function campus_geo.guard_walkable_portal() returns trigger language plpgsql as $$
begin
 if not exists(select 1 from campus_geo.walkable_areas a join campus_flow.routing_nodes n on n.id=new.node_id and n.reconstruction_id=a.reconstruction_id where a.id=new.area_id and n.is_active and n.approved_at is not null and n.approved_by is not null and st_coveredby(n.position,a.polygon)) then raise exception 'Portal must be an approved node inside the same walkable area frame' using errcode='23514';end if;return new;
end$$;
create or replace trigger walkable_area_portal_guard before insert on campus_geo.walkable_area_portals for each row execute function campus_geo.guard_walkable_portal();
create or replace trigger walkable_areas_immutable before update or delete on campus_geo.walkable_areas for each row execute function campus_flow.reject_history_mutation();
create or replace trigger walkable_portals_immutable before update or delete on campus_geo.walkable_area_portals for each row execute function campus_flow.reject_history_mutation();
create or replace trigger walkable_area_review_immutable before update or delete on campus_geo.walkable_area_reviews for each row execute function campus_flow.reject_history_mutation();
create or replace trigger walkable_area_revision after insert on campus_geo.walkable_area_reviews for each statement execute function campus_ops.bump_map_revision();
revoke all on campus_geo.walkable_areas,campus_geo.walkable_area_portals,campus_geo.walkable_area_reviews,campus_geo.current_walkable_area_reviews from public;
commit;
