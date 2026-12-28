begin;
create table if not exists campus_geo.outdoor_walkable_areas(
 id uuid primary key default gen_random_uuid(),campus_id uuid not null references campus_flow.campuses(id) on delete restrict,
 service_area_id uuid not null references campus_flow.service_areas(id) on delete restrict,
 name text not null check(length(name) between 1 and 100),
 polygon geometry(Polygon,4326) not null check(st_isvalid(polygon) and st_area(polygon::geography)>1 and st_npoints(polygon)<=128),
 reviewed_by uuid not null,reason text not null check(length(reason) between 1 and 500),created_at timestamptz not null default now()
);
create table if not exists campus_geo.outdoor_walkable_area_portals(
 area_id uuid not null references campus_geo.outdoor_walkable_areas(id) on delete restrict,
 node_id uuid not null references campus_flow.routing_nodes(id) on delete restrict,
 primary key(area_id,node_id)
);
create table if not exists campus_geo.outdoor_walkable_area_reviews(
 id bigint generated always as identity primary key,area_id uuid not null references campus_geo.outdoor_walkable_areas(id) on delete restrict,
 state text not null check(state in('OPEN','CLOSED')),congestion double precision not null default 0 check(congestion between 0 and 1),
 reviewer_id uuid not null,reason text not null check(length(reason) between 1 and 500),reviewed_at timestamptz not null default now()
);
create index if not exists outdoor_walkable_polygon_idx on campus_geo.outdoor_walkable_areas using gist(polygon);
create index if not exists outdoor_walkable_review_idx on campus_geo.outdoor_walkable_area_reviews(area_id,id desc);
create or replace view campus_geo.current_outdoor_walkable_area_reviews as select distinct on(area_id) * from campus_geo.outdoor_walkable_area_reviews order by area_id,id desc;
create or replace function campus_geo.guard_outdoor_walkable_area() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if not exists(select 1 from campus_flow.service_areas s where s.id=new.service_area_id and s.campus_id=new.campus_id and s.is_active and st_coveredby(new.polygon,s.boundary)) then raise exception 'Outdoor walkable area must lie inside active verified campus scope' using errcode='23514';end if;
 return new;
end$$;
create or replace trigger outdoor_walkable_geometry_guard before insert on campus_geo.outdoor_walkable_areas for each row execute function campus_geo.guard_outdoor_walkable_area();
create or replace function campus_geo.guard_outdoor_walkable_portal() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if not exists(select 1 from campus_geo.outdoor_walkable_areas a join campus_flow.routing_nodes n on n.id=new.node_id and n.campus_id=a.campus_id and n.service_area_id=a.service_area_id where a.id=new.area_id and n.scope='OUTDOOR' and n.is_active and n.approved_at is not null and n.approved_by is not null and st_coveredby(n.position,a.polygon)) then raise exception 'Outdoor portal must be same-scope reviewed active fixed node' using errcode='23514';end if;
 return new;
end$$;
create or replace trigger outdoor_walkable_portal_guard before insert on campus_geo.outdoor_walkable_area_portals for each row execute function campus_geo.guard_outdoor_walkable_portal();
create or replace function campus_geo.guard_outdoor_walkable_review() returns trigger language plpgsql set search_path=pg_catalog,public as $$
declare a campus_geo.outdoor_walkable_areas%rowtype;expected_count int;actual_count int;area_count int;vertex_budget bigint;edge_budget bigint;candidate_vertices int;
begin
 select * into a from campus_geo.outdoor_walkable_areas where id=new.area_id;
 if new.state='OPEN' then
  perform pg_advisory_xact_lock(hashtext('outdoor-walkable:'||a.campus_id::text));
  select count(*) into expected_count from campus_geo.outdoor_walkable_area_portals where area_id=a.id;
  select count(*) into actual_count from campus_geo.outdoor_walkable_area_portals p join campus_flow.routing_nodes n on n.id=p.node_id where p.area_id=a.id and n.is_active and n.approved_at is not null and n.approved_by is not null and n.scope='OUTDOOR' and n.service_area_id=a.service_area_id and st_coveredby(n.position,a.polygon);
  if expected_count not between 2 and 32 or actual_count<>expected_count then raise exception 'Outdoor area requires 2–32 matching fixed approved portals' using errcode='23514';end if;
  if exists(select 1 from campus_geo.outdoor_walkable_areas other join campus_geo.current_outdoor_walkable_area_reviews r on r.area_id=other.id and r.state='OPEN' where other.id<>a.id and other.campus_id=a.campus_id and st_intersects(other.polygon,a.polygon)) then raise exception 'Overlapping approved outdoor areas are ambiguous' using errcode='23514';end if;
  -- Bound the client visibility expansion using the same conservative
  -- maximum, reserving capacity for two request-local points per area.
  candidate_vertices:=st_npoints(a.polygon)+expected_count+2;
  select count(*)::int,coalesce(sum(v.n),0),coalesce(sum(v.n*(v.n-1)/2),0) into area_count,vertex_budget,edge_budget
  from (select st_npoints(other.polygon)+(select count(*)::int from campus_geo.outdoor_walkable_area_portals op where op.area_id=other.id)+2 n from campus_geo.outdoor_walkable_areas other join campus_geo.current_outdoor_walkable_area_reviews r on r.area_id=other.id and r.state='OPEN' where other.id<>a.id and other.campus_id=a.campus_id) v;
  if area_count+1>128 or vertex_budget+candidate_vertices>2048 or edge_budget+candidate_vertices*(candidate_vertices-1)/2>20000 then raise exception 'Outdoor visibility capacity exceeded' using errcode='23514';end if;
  if not exists(select 1 from campus_flow.service_areas s where s.id=a.service_area_id and s.is_active and s.campus_id=a.campus_id and st_coveredby(a.polygon,s.boundary)) then raise exception 'Outdoor scope no longer valid' using errcode='23514';end if;
 end if;
 return new;
end$$;
create or replace trigger outdoor_walkable_review_guard before insert on campus_geo.outdoor_walkable_area_reviews for each row execute function campus_geo.guard_outdoor_walkable_review();
create or replace trigger outdoor_walkable_immutable before update or delete on campus_geo.outdoor_walkable_areas for each row execute function campus_flow.reject_history_mutation();
create or replace trigger outdoor_walkable_portals_immutable before update or delete on campus_geo.outdoor_walkable_area_portals for each row execute function campus_flow.reject_history_mutation();
create or replace trigger outdoor_walkable_reviews_immutable before update or delete on campus_geo.outdoor_walkable_area_reviews for each row execute function campus_flow.reject_history_mutation();
create or replace trigger outdoor_walkable_map_revision after insert on campus_geo.outdoor_walkable_area_reviews for each statement execute function campus_ops.bump_map_revision();
revoke all on campus_geo.outdoor_walkable_areas,campus_geo.outdoor_walkable_area_portals,campus_geo.outdoor_walkable_area_reviews,campus_geo.current_outdoor_walkable_area_reviews from public;
commit;
