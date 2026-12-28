begin;
-- Raw input path and derived (intersection-expanded) path are distinct,
-- immutable objects. Candidate sourceIndex refers to derived vertex order.
create table if not exists campus_geo.path_origins (
 id uuid primary key default gen_random_uuid(),job_id uuid not null references campus_flow.processing_jobs(id) on delete restrict,path_key text not null,
 raw_hash text not null check(raw_hash ~ '^[a-f0-9]{64}$'),coordinates jsonb not null,official_source_path_id uuid references campus_flow.map_source_paths(id) on delete restrict,
 created_at timestamptz not null default now(),unique(job_id,path_key),check(jsonb_typeof(coordinates)='array')
);
create table if not exists campus_geo.path_derivations (
 id uuid primary key default gen_random_uuid(),origin_id uuid not null references campus_geo.path_origins(id) on delete restrict,
 derived_hash text not null check(derived_hash ~ '^[a-f0-9]{64}$'),coordinates jsonb not null,vertex_count int not null check(vertex_count>=2),
 algorithm_version text not null,created_at timestamptz not null default now(),unique(origin_id,derived_hash),check(jsonb_typeof(coordinates)='array' and jsonb_array_length(coordinates)=vertex_count)
);
create table if not exists campus_geo.candidate_path_sources (
 candidate_id uuid not null references campus_flow.candidates(id) on delete restrict,ordinal int not null check(ordinal>=0),
 derivation_id uuid not null references campus_geo.path_derivations(id) on delete restrict,primary key(candidate_id,ordinal),unique(candidate_id,derivation_id)
);
create table if not exists campus_geo.candidate_path_refs (
 candidate_id uuid not null,ordinal int not null check(ordinal>=0),derivation_id uuid not null,vertex_index int not null check(vertex_index>=0),
 primary key(candidate_id,ordinal),foreign key(candidate_id,derivation_id) references campus_geo.candidate_path_sources(candidate_id,derivation_id) on delete restrict
);
create or replace function campus_geo.guard_path_vertex() returns trigger language plpgsql as $$declare n int;begin select vertex_count into n from campus_geo.path_derivations where id=new.derivation_id;if n is null or new.vertex_index>=n then raise exception 'Derived path vertex reference out of range' using errcode='23514';end if;return new;end$$;
create or replace trigger candidate_path_vertex_guard before insert or update on campus_geo.candidate_path_refs for each row execute function campus_geo.guard_path_vertex();
create or replace trigger origin_immutable before update or delete on campus_geo.path_origins for each row execute function campus_flow.reject_history_mutation();
create or replace trigger derivation_immutable before update or delete on campus_geo.path_derivations for each row execute function campus_flow.reject_history_mutation();
create or replace trigger path_source_immutable before update or delete on campus_geo.candidate_path_sources for each row execute function campus_flow.reject_history_mutation();
create or replace trigger path_ref_immutable before update or delete on campus_geo.candidate_path_refs for each row execute function campus_flow.reject_history_mutation();
create or replace trigger map_source_paths_immutable before update or delete on campus_flow.map_source_paths for each row execute function campus_flow.reject_history_mutation();
create or replace function campus_geo.guard_candidate_origin() returns trigger language plpgsql as $$begin
 if (new.campus_id,new.entity_kind,new.generator_version_id,new.processing_job_id,new.candidate_score,new.feature_set,new.original_payload,new.original_geometry,new.created_at) is distinct from (old.campus_id,old.entity_kind,old.generator_version_id,old.processing_job_id,old.candidate_score,old.feature_set,old.original_payload,old.original_geometry,old.created_at) then raise exception 'Candidate original evidence is immutable' using errcode='55000';end if;return new;end$$;
create or replace trigger candidate_original_immutable before update on campus_flow.candidates for each row execute function campus_geo.guard_candidate_origin();
revoke all on all tables in schema campus_geo from public;
commit;
