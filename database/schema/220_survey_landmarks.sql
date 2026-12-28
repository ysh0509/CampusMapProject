begin;
alter table campus_geo.campus_survey_imports add column if not exists footprint_count integer not null default 0 check(footprint_count>=0);
create table if not exists campus_geo.campus_survey_footprints(
 import_id uuid not null references campus_geo.campus_survey_imports(id) on delete restrict,source_way_id text not null,name text,
 geometry geometry(Polygon,4326) not null check(st_isvalid(geometry) and st_area(geometry)>0),
 suggested_building_id uuid references campus_flow.buildings(id) on delete restrict,source_ref jsonb not null,
 primary key(import_id,source_way_id)
);
create table if not exists campus_geo.campus_survey_footprint_reviews(
 id bigint generated always as identity primary key,import_id uuid not null,source_way_id text not null,
 decision text not null check(decision in('APPROVED','REJECTED')),building_id uuid references campus_flow.buildings(id) on delete restrict,
 reviewer_id uuid not null,reason text not null,created_at timestamptz not null default now(),
 foreign key(import_id,source_way_id) references campus_geo.campus_survey_footprints(import_id,source_way_id),
 check((decision='APPROVED' and building_id is not null) or (decision='REJECTED' and building_id is null))
);
create table if not exists campus_geo.campus_survey_poi_reviews(
 id bigint generated always as identity primary key,import_id uuid not null,source_id text not null,
 decision text not null check(decision in('APPROVED','REJECTED')),label text,poi_kind text check(poi_kind in('CAFE','BUILDING_ENTRY','CAMPUS_GATE','OTHER')),
 building_id uuid references campus_flow.buildings(id) on delete restrict,routing_node_id uuid references campus_flow.routing_nodes(id) on delete restrict,
 reviewer_id uuid not null,reason text not null,created_at timestamptz not null default now(),
 foreign key(import_id,source_id) references campus_geo.campus_survey_pois(import_id,source_id),
 check((decision='APPROVED' and label is not null and length(label) between 1 and 100 and poi_kind is not null) or (decision='REJECTED' and label is null and poi_kind is null and building_id is null and routing_node_id is null))
);
create index if not exists survey_footprint_review_latest on campus_geo.campus_survey_footprint_reviews(import_id,source_way_id,id desc);
create index if not exists survey_poi_review_latest on campus_geo.campus_survey_poi_reviews(import_id,source_id,id desc);
create or replace view campus_geo.current_survey_footprint_reviews as select * from (select distinct on(import_id,source_way_id) * from campus_geo.campus_survey_footprint_reviews order by import_id,source_way_id,id desc) v where decision='APPROVED';
create or replace view campus_geo.current_survey_poi_reviews as select * from (select distinct on(import_id,source_id) * from campus_geo.campus_survey_poi_reviews order by import_id,source_id,id desc) v where decision='APPROVED';
create or replace function campus_geo.guard_survey_footprint_source() returns trigger language plpgsql as $$
begin
 if not exists(select 1 from campus_geo.campus_survey_imports i join campus_flow.service_areas a on a.id=i.service_area_id and a.campus_id=i.campus_id where i.id=new.import_id and st_coveredby(new.geometry,a.boundary) and (new.suggested_building_id is null or exists(select 1 from campus_flow.buildings b where b.id=new.suggested_building_id and b.campus_id=i.campus_id))) then raise exception 'Footprint scope/building hint mismatch' using errcode='23514';end if;return new;
end$$;
create or replace trigger survey_footprint_source_guard before insert on campus_geo.campus_survey_footprints for each row execute function campus_geo.guard_survey_footprint_source();
create or replace function campus_geo.guard_survey_landmark_review() returns trigger language plpgsql as $$
declare i record;p geometry;
begin
 if new.decision<>'APPROVED' then return new;end if;
 select * into i from campus_geo.campus_survey_imports where id=new.import_id;
 if not found or (new.building_id is not null and not exists(select 1 from campus_flow.buildings b where b.id=new.building_id and b.campus_id=i.campus_id)) then raise exception 'Landmark review belongs to another campus' using errcode='23514';end if;
 if tg_table_name='campus_survey_poi_reviews' then
  if new.routing_node_id is not null then
   select position into p from campus_geo.campus_survey_pois where import_id=new.import_id and source_id=new.source_id;
   if not exists(select 1 from campus_flow.routing_nodes n where n.id=new.routing_node_id and n.campus_id=i.campus_id and n.service_area_id=i.service_area_id and n.scope='OUTDOOR' and n.is_active and n.approved_at is not null and n.approved_by is not null and st_dwithin(n.position::geography,p::geography,25) and exists(select 1 from campus_flow.routing_edges e where e.is_active and e.scope='OUTDOOR' and e.approved_at is not null and (e.from_node_id=n.id or e.to_node_id=n.id))) then raise exception 'POI routing node not approved or not connected' using errcode='23514';end if;
  end if;
 else
  perform pg_advisory_xact_lock(hashtext('survey-building:'||new.building_id::text));
  if exists(select 1 from campus_geo.current_survey_footprint_reviews v where v.building_id=new.building_id and (v.import_id,v.source_way_id)<>(new.import_id,new.source_way_id)) then raise exception 'Another footprint review is active for this building' using errcode='23514';end if;
 end if;
 return new;
end$$;
create or replace trigger survey_footprint_review_guard before insert on campus_geo.campus_survey_footprint_reviews for each row execute function campus_geo.guard_survey_landmark_review();
create or replace trigger survey_poi_review_guard before insert on campus_geo.campus_survey_poi_reviews for each row execute function campus_geo.guard_survey_landmark_review();
create or replace trigger survey_footprint_source_immutable before update or delete on campus_geo.campus_survey_footprints for each row execute function campus_flow.reject_history_mutation();
create or replace trigger survey_footprint_review_immutable before update or delete on campus_geo.campus_survey_footprint_reviews for each row execute function campus_flow.reject_history_mutation();
create or replace trigger survey_poi_review_immutable before update or delete on campus_geo.campus_survey_poi_reviews for each row execute function campus_flow.reject_history_mutation();
create or replace trigger survey_footprint_map_revision after insert on campus_geo.campus_survey_footprint_reviews for each statement execute function campus_ops.bump_map_revision();
create or replace trigger survey_poi_map_revision after insert on campus_geo.campus_survey_poi_reviews for each statement execute function campus_ops.bump_map_revision();
revoke all on campus_geo.campus_survey_footprints,campus_geo.campus_survey_footprint_reviews,campus_geo.campus_survey_poi_reviews,campus_geo.current_survey_footprint_reviews,campus_geo.current_survey_poi_reviews from public;
commit;
