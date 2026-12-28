begin;
-- Construction areas temporarily close real paths without deleting source
-- topology. A report without a verified polygon stays an issue, not a closure.
create table if not exists campus_ops.construction_zones(
 id uuid primary key default gen_random_uuid(),campus_id uuid not null references campus_flow.campuses(id) on delete restrict,
 name text not null check(length(name) between 1 and 120),geometry geometry(MultiPolygon,4326) not null check(st_isvalid(geometry) and st_area(geometry::geography)>.1 and st_npoints(geometry)<=128),
 source_ref jsonb not null,created_by uuid not null,created_at timestamptz not null default now()
);
create table if not exists campus_ops.construction_zone_reviews(
 id bigint generated always as identity primary key,zone_id uuid not null references campus_ops.construction_zones(id) on delete restrict,
 state text not null check(state in('CLOSED','OPEN')),effective_from timestamptz not null default now(),effective_until timestamptz,
 reviewer_id uuid not null,reason text not null,reviewed_at timestamptz not null default now(),
 check(effective_until is null or effective_until>effective_from)
);
create index if not exists construction_geometry_idx on campus_ops.construction_zones using gist(geometry);
create index if not exists construction_review_latest_idx on campus_ops.construction_zone_reviews(zone_id,id desc);
create or replace view campus_ops.current_construction_zones as
select z.*,r.id review_id,r.effective_from,r.effective_until from campus_ops.construction_zones z join
(select distinct on(zone_id) * from campus_ops.construction_zone_reviews where effective_from<=now() order by zone_id,effective_from desc,id desc) r on r.zone_id=z.id
where r.state='CLOSED' and (r.effective_until is null or r.effective_until>now());
create or replace trigger construction_zones_immutable before update or delete on campus_ops.construction_zones for each row execute function campus_flow.reject_history_mutation();
create or replace trigger construction_zone_reviews_immutable before update or delete on campus_ops.construction_zone_reviews for each row execute function campus_flow.reject_history_mutation();
create or replace trigger construction_map_revision after insert on campus_ops.construction_zone_reviews for each statement execute function campus_ops.bump_map_revision();
-- Physical structures and logical service/building labels must not be merged
-- into one ID. Membership is a separately sourced relationship.
create table if not exists campus_geo.physical_building_structures(
 id uuid primary key default gen_random_uuid(),campus_id uuid not null references campus_flow.campuses(id) on delete restrict,
 code text not null,name text not null,source_ref jsonb not null,created_at timestamptz not null default now(),unique(campus_id,code)
);
create table if not exists campus_geo.physical_structure_members(
 structure_id uuid not null references campus_geo.physical_building_structures(id) on delete restrict,
 building_id uuid not null references campus_flow.buildings(id) on delete restrict,relationship_state text not null check(relationship_state in('REPORTED','VERIFIED')),
 source_ref jsonb not null,primary key(structure_id,building_id)
);
create table if not exists campus_geo.structure_floor_links(
 id uuid primary key default gen_random_uuid(),structure_id uuid not null references campus_geo.physical_building_structures(id) on delete restrict,
 from_floor_id uuid not null references campus_flow.floors(id) on delete restrict,to_floor_id uuid not null references campus_flow.floors(id) on delete restrict,
 relationship_state text not null check(relationship_state in('REPORTED','VERIFIED')),source_ref jsonb not null,
 physical_elevation_difference_m double precision,reviewed_at timestamptz,reviewed_by uuid,
 check(from_floor_id<>to_floor_id),check(relationship_state<>'VERIFIED' or (reviewed_at is not null and reviewed_by is not null and physical_elevation_difference_m is not null))
);
create or replace function campus_geo.guard_physical_structure_membership() returns trigger language plpgsql as $$
begin
 if tg_table_name='physical_structure_members' then
  if not exists(select 1 from campus_geo.physical_building_structures s join campus_flow.buildings b on b.campus_id=s.campus_id where s.id=new.structure_id and b.id=new.building_id) then raise exception 'Physical structure and logical facility must share campus' using errcode='23514';end if;
 else
  if not exists(select 1 from campus_flow.floors a join campus_flow.floors b on b.id=new.to_floor_id join campus_geo.physical_structure_members m1 on m1.building_id=a.building_id and m1.structure_id=new.structure_id join campus_geo.physical_structure_members m2 on m2.building_id=b.building_id and m2.structure_id=new.structure_id where a.id=new.from_floor_id and (new.relationship_state<>'VERIFIED' or (m1.relationship_state='VERIFIED' and m2.relationship_state='VERIFIED'))) then raise exception 'Floor link requires matching verified physical structure membership' using errcode='23514';end if;
 end if;return new;
end$$;
create or replace trigger structure_membership_guard before insert or update on campus_geo.physical_structure_members for each row execute function campus_geo.guard_physical_structure_membership();
create or replace trigger structure_floor_link_guard before insert or update on campus_geo.structure_floor_links for each row execute function campus_geo.guard_physical_structure_membership();
insert into campus_geo.physical_building_structures(campus_id,code,name,source_ref)
values('10000000-0000-0000-0000-000000000001','DGU-STRUCTURE-NAMSAN-NEW-ENGINEERING','남산학사·신공학관 공동 구조','{"source":"USER_REPORTED","recordedAt":"2026-12-28","scope":"shared physical structure; floor alignment and access routes unverified"}')
on conflict(campus_id,code) do nothing;
insert into campus_geo.physical_structure_members(structure_id,building_id,relationship_state,source_ref)
select s.id,b.id,'REPORTED','{"source":"USER_REPORTED","floorMapping":"UNKNOWN"}' from campus_geo.physical_building_structures s join campus_flow.buildings b on b.campus_id=s.campus_id and b.code in('DGU-SEOUL-B025','DGU-SEOUL-B026') where s.code='DGU-STRUCTURE-NAMSAN-NEW-ENGINEERING'
on conflict(structure_id,building_id) do nothing;
create table if not exists campus_geo.structure_access_observations(
 structure_id uuid not null references campus_geo.physical_building_structures(id) on delete restrict,
 access_key text not null,logical_building_id uuid references campus_flow.buildings(id) on delete restrict,
 level_label text not null,verification_state text not null check(verification_state in('REPORTED','APPROACH_OBSERVED','ENTRANCE_VERIFIED')),
 position geometry(Point,4326),source_ref jsonb not null,primary key(structure_id,access_key),
 check(verification_state<>'ENTRANCE_VERIFIED' or position is not null)
);
insert into campus_geo.structure_access_observations(structure_id,access_key,logical_building_id,level_label,verification_state,source_ref)
select s.id,v.access_key,b.id,v.level_label,v.state,v.source_ref::jsonb from campus_geo.physical_building_structures s join campus_flow.buildings b on b.campus_id=s.campus_id and b.code='DGU-SEOUL-B025'
cross join(values
 ('LOWER-1F','1F','APPROACH_OBSERVED','{"official":"https://dorm.dongguk.edu/page/2121","roadview":"https://map.naver.com/p/search/동국대학교%20남산학사/place/21052289?p=FBNFbA-vpWfx1ykcrTMYRA,108.57,10,80,Float","capture":"2026-09","limitation":"Lower approach plaza and separate steps observed, door floor plaque and exact point not readable"}'),
 ('UPPER-3F','3F','REPORTED','{"source":"USER_REPORTED","limitation":"Existing map shows upper entrance, exact OSM node/floor identity not independently verified"}')
) v(access_key,level_label,state,source_ref) where s.code='DGU-STRUCTURE-NAMSAN-NEW-ENGINEERING'
on conflict(structure_id,access_key) do nothing;
commit;
