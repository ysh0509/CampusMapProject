begin;
alter table campus_flow.routing_edges drop constraint if exists routing_edge_grade_quality_ck;
alter table campus_flow.routing_edges add constraint routing_edge_grade_quality_ck check(grade_quality in('UNKNOWN','LEGACY_UNVERIFIED','COARSE_ESTIMATE','TOPOGRAPHIC_TIN_ESTIMATE','NATIVE_DEM_ESTIMATE','OSM_TAG_REVIEWED','MEASURED'));
do $$declare n text;begin
 select conname into n from pg_constraint where conrelid='campus_geo.campus_survey_approval_details'::regclass and contype='c' and pg_get_constraintdef(oid) like '%grade_status%COARSE_ESTIMATE%';
 if n is not null then execute format('alter table campus_geo.campus_survey_approval_details drop constraint %I',n);end if;
 alter table campus_geo.campus_survey_approval_details add constraint survey_grade_status_ck check(grade_status in('UNKNOWN','COARSE_ESTIMATE','TOPOGRAPHIC_TIN_ESTIMATE','NATIVE_DEM_ESTIMATE','OSM_TAG_REVIEWED','MEASURED'));
end$$;
commit;
