begin;
-- Campus navigation scope is not a guessed administrative-dong assignment.
do $$declare n text;begin
 select conname into n from pg_constraint where conrelid='campus_flow.service_areas'::regclass and contype='c' and pg_get_constraintdef(oid) like '%administrative_level%ADMINISTRATIVE_DONG%';
 if n is not null then execute format('alter table campus_flow.service_areas drop constraint %I',n);end if;
 if not exists(select 1 from pg_constraint where conrelid='campus_flow.service_areas'::regclass and conname='service_area_scope_kind_ck') then
  alter table campus_flow.service_areas add constraint service_area_scope_kind_ck check(administrative_level in('ADMINISTRATIVE_DONG','CAMPUS_NAVIGATION_SCOPE'));
 end if;
end$$;
create table if not exists campus_geo.campus_survey_imports(
 id uuid primary key default gen_random_uuid(),campus_id uuid not null references campus_flow.campuses(id) on delete restrict,
 evidence_sha256 text not null check(evidence_sha256~'^[a-f0-9]{64}$'),job_id uuid not null unique references campus_flow.processing_jobs(id) on delete restrict,
 service_area_id uuid not null references campus_flow.service_areas(id) on delete restrict,map_source_id uuid not null references campus_flow.map_sources(id) on delete restrict,
 source_ref jsonb not null,node_count int not null check(node_count>=0),edge_count int not null check(edge_count>=0),poi_count int not null check(poi_count>=0),
 created_by uuid not null,created_at timestamptz not null default now(),unique(campus_id,evidence_sha256)
);
create table if not exists campus_geo.campus_survey_pois(
 import_id uuid not null references campus_geo.campus_survey_imports(id) on delete restrict,source_id text not null,poi_kind text not null,
 name text,position geometry(Point,4326) not null,shared_node_candidate_id uuid references campus_flow.candidates(id) on delete restrict,source_ref jsonb not null,
 primary key(import_id,source_id)
);
create table if not exists campus_geo.campus_survey_approval_details(
 candidate_id uuid primary key references campus_flow.candidates(id) on delete restrict,
 accessibility_status text not null check(accessibility_status in('UNKNOWN','VERIFIED_ACCESSIBLE','VERIFIED_INACCESSIBLE')),
 elevation_status text check(elevation_status in('UNKNOWN','OSM_TAG_REVIEWED','MEASURED')),
 elevation_m double precision,grade_status text check(grade_status in('UNKNOWN','COARSE_ESTIMATE','TOPOGRAPHIC_TIN_ESTIMATE','OSM_TAG_REVIEWED','MEASURED')),
 slope_ratio double precision,direction text check(direction in('BIDIRECTIONAL','FORWARD','REVERSE')),reviewer_id uuid not null,
 reason text not null,reviewed_at timestamptz not null default now(),
 check(elevation_m is null or elevation_m between -500 and 9000),check(slope_ratio is null or abs(slope_ratio)<=2)
);
alter table campus_flow.routing_nodes add column if not exists estimated_elevation_m double precision;
alter table campus_flow.routing_nodes add column if not exists elevation_quality text not null default 'UNKNOWN';
alter table campus_flow.routing_edges add column if not exists grade_quality text not null default 'UNKNOWN';
alter table campus_flow.routing_nodes add column if not exists accessibility_status text not null default 'UNKNOWN';
alter table campus_flow.routing_edges add column if not exists accessibility_status text not null default 'UNKNOWN';
do $$begin
 if not exists(select 1 from pg_constraint where conrelid='campus_flow.routing_nodes'::regclass and conname='routing_node_elevation_quality_ck') then
  alter table campus_flow.routing_nodes add constraint routing_node_elevation_quality_ck check(elevation_quality in('UNKNOWN','LEGACY_UNVERIFIED','OSM_TAG_REVIEWED','MEASURED') and (estimated_elevation_m is null or estimated_elevation_m between -500 and 9000));
  alter table campus_flow.routing_nodes add constraint routing_node_accessibility_status_ck check(accessibility_status in('UNKNOWN','VERIFIED_ACCESSIBLE','VERIFIED_INACCESSIBLE'));
  alter table campus_flow.routing_edges add constraint routing_edge_grade_quality_ck check(grade_quality in('UNKNOWN','LEGACY_UNVERIFIED','COARSE_ESTIMATE','TOPOGRAPHIC_TIN_ESTIMATE','OSM_TAG_REVIEWED','MEASURED'));
  alter table campus_flow.routing_edges add constraint routing_edge_accessibility_status_ck check(accessibility_status in('UNKNOWN','VERIFIED_ACCESSIBLE','VERIFIED_INACCESSIBLE'));
 end if;
end$$;
update campus_flow.routing_nodes set elevation_quality='LEGACY_UNVERIFIED' where elevation_m is not null and elevation_quality='UNKNOWN';
update campus_flow.routing_edges set grade_quality='LEGACY_UNVERIFIED' where slope_ratio is not null and grade_quality='UNKNOWN';
create or replace trigger survey_import_immutable before update or delete on campus_geo.campus_survey_imports for each row execute function campus_flow.reject_history_mutation();
create or replace trigger survey_pois_immutable before update or delete on campus_geo.campus_survey_pois for each row execute function campus_flow.reject_history_mutation();
create or replace trigger survey_approval_immutable before update or delete on campus_geo.campus_survey_approval_details for each row execute function campus_flow.reject_history_mutation();
revoke all on campus_geo.campus_survey_imports,campus_geo.campus_survey_pois,campus_geo.campus_survey_approval_details from public;
commit;
