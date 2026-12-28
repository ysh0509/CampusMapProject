begin;
alter table campus_flow.service_areas drop constraint if exists service_area_scope_kind_ck;
alter table campus_flow.service_areas add constraint service_area_scope_kind_ck check(administrative_level in('ADMINISTRATIVE_DONG','CAMPUS_NAVIGATION_SCOPE','CAMPUS_ACCESS_APPROACH_SCOPE'));
create table if not exists campus_geo.campus_survey_supplementary_jobs(
 job_id uuid primary key references campus_flow.processing_jobs(id) on delete restrict,
 import_id uuid not null references campus_geo.campus_survey_imports(id) on delete restrict,
 correction_key text not null,correction_kind text not null check(correction_kind in('MANUAL_NODE','MANUAL_EDGE','ACCESS_APPROACH')),
 source_ref jsonb not null,created_at timestamptz not null default now(),unique(import_id,correction_key)
);
create index if not exists survey_supplement_import_idx on campus_geo.campus_survey_supplementary_jobs(import_id);
create or replace trigger survey_supplement_immutable before update or delete on campus_geo.campus_survey_supplementary_jobs for each row execute function campus_flow.reject_history_mutation();
revoke all on campus_geo.campus_survey_supplementary_jobs from public;
commit;
