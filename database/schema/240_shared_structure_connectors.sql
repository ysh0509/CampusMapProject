begin;
-- Verification is append-only. Physical-structure membership is not the same
-- as sharing a floor plane or being authorized to traverse a passage.
create table if not exists campus_geo.structure_member_reviews(
 id bigint generated always as identity primary key,structure_id uuid not null,building_id uuid not null,
 state text not null check(state in('VERIFIED','REVOKED')),reviewer_id uuid not null,reason text not null,source_ref jsonb not null,created_at timestamptz not null default now(),
 foreign key(structure_id,building_id) references campus_geo.physical_structure_members(structure_id,building_id)
);
create index if not exists structure_member_review_latest_idx on campus_geo.structure_member_reviews(structure_id,building_id,id desc);
create or replace view campus_geo.current_structure_members as
select m.structure_id,m.building_id,coalesce(r.state,m.relationship_state) as state,m.source_ref,r.id as latest_review_id
from campus_geo.physical_structure_members m left join lateral(select state,id from campus_geo.structure_member_reviews v where v.structure_id=m.structure_id and v.building_id=m.building_id order by id desc limit 1)r on true;
alter table campus_geo.structure_floor_links add column if not exists connector_class text not null default 'VERTICAL' check(connector_class in('PASSAGE','VERTICAL'));
create table if not exists campus_geo.structure_floor_link_reviews(
 id bigint generated always as identity primary key,link_id uuid not null references campus_geo.structure_floor_links(id) on delete restrict,
 state text not null check(state in('VERIFIED','REVOKED')),reviewer_id uuid not null,reason text not null,created_at timestamptz not null default now()
);
create index if not exists structure_floor_link_review_latest_idx on campus_geo.structure_floor_link_reviews(link_id,id desc);
create or replace view campus_geo.current_verified_structure_links as
select l.* from campus_geo.structure_floor_links l join campus_flow.floors fa on fa.id=l.from_floor_id join campus_flow.floors fb on fb.id=l.to_floor_id
join campus_geo.current_structure_members ma on ma.structure_id=l.structure_id and ma.building_id=fa.building_id and ma.state='VERIFIED'
join campus_geo.current_structure_members mb on mb.structure_id=l.structure_id and mb.building_id=fb.building_id and mb.state='VERIFIED'
left join lateral(select state from campus_geo.structure_floor_link_reviews r where r.link_id=l.id order by id desc limit 1) review on true
where l.relationship_state='VERIFIED' and coalesce(review.state,'VERIFIED')='VERIFIED'
and (l.connector_class<>'PASSAGE' or abs(l.physical_elevation_difference_m)<=.5);
create or replace function campus_geo.guard_physical_structure_membership() returns trigger language plpgsql as $$
begin
 if tg_table_name='physical_structure_members' then
  if not exists(select 1 from campus_geo.physical_building_structures s join campus_flow.buildings b on b.campus_id=s.campus_id where s.id=new.structure_id and b.id=new.building_id) then raise exception 'Physical structure and logical facility must share campus' using errcode='23514';end if;
 else
  if not exists(select 1 from campus_flow.floors a join campus_flow.floors b on b.id=new.to_floor_id join campus_geo.current_structure_members m1 on m1.building_id=a.building_id and m1.structure_id=new.structure_id join campus_geo.current_structure_members m2 on m2.building_id=b.building_id and m2.structure_id=new.structure_id where a.id=new.from_floor_id and a.building_id<>b.building_id and (new.relationship_state<>'VERIFIED' or (m1.state='VERIFIED' and m2.state='VERIFIED'))) then raise exception 'Cross-facility floor link requires matching verified physical structure membership' using errcode='23514';end if;
  if new.relationship_state='VERIFIED' and new.connector_class='PASSAGE' and abs(new.physical_elevation_difference_m)>.5 then raise exception 'Same-level passage has inconsistent elevation evidence' using errcode='23514';end if;
 end if;return new;
end$$;
create or replace trigger physical_structure_members_immutable before update or delete on campus_geo.physical_structure_members for each row execute function campus_flow.reject_history_mutation();
create or replace trigger structure_member_reviews_immutable before update or delete on campus_geo.structure_member_reviews for each row execute function campus_flow.reject_history_mutation();
create or replace trigger structure_floor_links_immutable before update or delete on campus_geo.structure_floor_links for each row execute function campus_flow.reject_history_mutation();
create or replace trigger structure_link_reviews_immutable before update or delete on campus_geo.structure_floor_link_reviews for each row execute function campus_flow.reject_history_mutation();
create or replace trigger structure_member_revision after insert on campus_geo.structure_member_reviews for each statement execute function campus_ops.bump_map_revision();
create or replace trigger structure_link_revision after insert on campus_geo.structure_floor_link_reviews for each statement execute function campus_ops.bump_map_revision();
alter table campus_flow.routing_edges add column if not exists shared_structure_link_id uuid references campus_geo.structure_floor_links(id) on delete restrict;
alter table campus_flow.routing_edges drop constraint if exists routing_edges_geometry_or_vertical;
alter table campus_flow.routing_edges add constraint routing_edges_geometry_or_vertical check(scope='TRANSFER' or path_geometry is not null or (scope='INDOOR' and source_path='[]'::jsonb and distance_m>0 and (kind in('STAIRS','ELEVATOR','ESCALATOR') or (kind='WALK' and shared_structure_link_id is not null))));
create or replace function campus_geo.valid_shared_structure_connector(link_id uuid,from_floor uuid,to_floor uuid,edge_kind campus_flow.edge_kind) returns boolean language sql stable as $$
 select exists(select 1 from campus_geo.current_verified_structure_links l where l.id=link_id and ((l.from_floor_id=from_floor and l.to_floor_id=to_floor) or (l.to_floor_id=from_floor and l.from_floor_id=to_floor)) and ((l.connector_class='PASSAGE' and edge_kind='WALK') or (l.connector_class='VERTICAL' and edge_kind in('STAIRS','ELEVATOR','ESCALATOR'))));
$$;
create or replace function campus_flow.validate_vertical_connector() returns trigger language plpgsql as $$
declare a campus_flow.routing_nodes%rowtype;b campus_flow.routing_nodes%rowtype;
begin
 if tg_op='UPDATE' and old.is_active and not new.is_active and (to_jsonb(new)-array['is_active','updated_at']) is not distinct from (to_jsonb(old)-array['is_active','updated_at']) then return new;end if;
 if new.shared_structure_link_id is not null and (new.scope<>'INDOOR' or new.path_geometry is not null) then raise exception 'Shared structure connector cannot invent a planar geometry' using errcode='23514';end if;
 if new.scope='INDOOR' and new.path_geometry is null then
  select * into a from campus_flow.routing_nodes where id=new.from_node_id;select * into b from campus_flow.routing_nodes where id=new.to_node_id;
  if a.id is null or b.id is null or a.scope<>'INDOOR' or b.scope<>'INDOOR' or a.building_id is null or b.building_id is null or a.floor_id is null or b.floor_id is null or a.floor_id=b.floor_id or a.campus_id<>new.campus_id or b.campus_id<>new.campus_id or not a.is_active or not b.is_active then raise exception 'Connector requires distinct-floor approved indoor endpoints' using errcode='23514';end if;
  if a.building_id<>b.building_id then
   if not campus_geo.valid_shared_structure_connector(new.shared_structure_link_id,a.floor_id,b.floor_id,new.kind) then raise exception 'Cross-facility connector requires verified structure floor link' using errcode='23514';end if;
  elsif new.shared_structure_link_id is not null or new.kind not in('STAIRS','ELEVATOR','ESCALATOR') then raise exception 'Same-building vertical link must use valid vertical types' using errcode='23514';end if;
  if (new.kind='ELEVATOR' and (a.kind<>'ELEVATOR' or b.kind<>'ELEVATOR')) or (new.kind='STAIRS' and (a.kind<>'STAIR' or b.kind<>'STAIR')) then raise exception 'Connector endpoint kinds do not match' using errcode='23514';end if;
 end if;
 return new;
end$$;
-- Cross-logical-building admission remains prohibited without the explicit
-- reviewed physical-structure connector.
create or replace function campus_flow.guard_edge_binding() returns trigger language plpgsql as $$
declare a campus_flow.routing_nodes%rowtype;b campus_flow.routing_nodes%rowtype;
begin
 if tg_op='UPDATE' and old.is_active and not new.is_active and (to_jsonb(new)-array['is_active','updated_at']) is not distinct from (to_jsonb(old)-array['is_active','updated_at']) then return new;end if;
 if tg_op='UPDATE' and new.campus_id is not distinct from old.campus_id and new.from_node_id is not distinct from old.from_node_id and new.to_node_id is not distinct from old.to_node_id and new.scope is not distinct from old.scope and new.coordinate_space is not distinct from old.coordinate_space and new.from_floor_plan_id is not distinct from old.from_floor_plan_id and new.to_floor_plan_id is not distinct from old.to_floor_plan_id and new.shared_structure_link_id is not distinct from old.shared_structure_link_id and new.path_geometry is not distinct from old.path_geometry and new.is_active is not distinct from old.is_active then return new;end if;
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
  if a.scope<>'INDOOR' or b.scope<>'INDOOR' or (a.building_id is distinct from b.building_id and not campus_geo.valid_shared_structure_connector(new.shared_structure_link_id,a.floor_id,b.floor_id,new.kind)) or a.coordinate_space is distinct from b.coordinate_space or new.coordinate_space is distinct from a.coordinate_space then raise exception 'Indoor edge coordinate/building mismatch' using errcode='23514';end if;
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

create table if not exists campus_geo.structure_connection_observations(
 structure_id uuid not null references campus_geo.physical_building_structures(id) on delete restrict,observation_key text not null,from_logical_building_id uuid not null references campus_flow.buildings(id) on delete restrict,to_logical_building_id uuid not null references campus_flow.buildings(id) on delete restrict,
 stated_level_label text not null,connection_kind text not null,evidence_state text not null,source_ref jsonb not null,primary key(structure_id,observation_key),
 check(from_logical_building_id<>to_logical_building_id)
);
insert into campus_geo.structure_connection_observations(structure_id,observation_key,from_logical_building_id,to_logical_building_id,stated_level_label,connection_kind,evidence_state,source_ref)
select s.id,v.key,a.id,b.id,v.level,'PASSAGE','OFFICIAL_DESCRIPTION_ONLY','{"url":"https://dorm.dongguk.edu/page/2125","note":"Official dorm floor directory lists connecting passage at this labelled level; exact endpoints and physical elevation alignment unverified."}'::jsonb
from campus_geo.physical_building_structures s join campus_flow.buildings a on a.campus_id=s.campus_id and a.code='DGU-SEOUL-B025' join campus_flow.buildings b on b.campus_id=s.campus_id and b.code='DGU-SEOUL-B026'
cross join(values('PASSAGE-1F','1F'),('PASSAGE-3F','3F'))v(key,level) where s.code='DGU-STRUCTURE-NAMSAN-NEW-ENGINEERING' on conflict(structure_id,observation_key) do nothing;
revoke all on campus_geo.structure_connection_observations from public;
revoke all on campus_geo.structure_member_reviews,campus_geo.structure_floor_link_reviews,campus_geo.current_structure_members,campus_geo.current_verified_structure_links from public;
commit;
