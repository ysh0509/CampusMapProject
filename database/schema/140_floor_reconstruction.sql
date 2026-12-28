begin;
create schema if not exists campus_geo;
revoke all on schema campus_geo from public;
-- Floor keys are labels, not assumed consecutive integers (basements,
-- mezzanines, rooftop and local naming conventions are distinct).
alter table campus_flow.floors add column if not exists floor_key text;
update campus_flow.floors set floor_key=case when floor_number<0 then 'B'||abs(floor_number)::text else floor_number::text end where floor_key is null;
alter table campus_flow.floors alter column floor_key set not null;
alter table campus_flow.floors alter column floor_number drop not null;
create unique index if not exists floor_building_key_unique on campus_flow.floors(building_id,floor_key);
-- Old client inserts may still supply an unambiguous integer floor; derive
-- its key at the boundary instead of creating a second independent identity.
create or replace function campus_geo.set_floor_key() returns trigger language plpgsql as $$begin
 if new.floor_key is null and new.floor_number is not null then new.floor_key=case when new.floor_number<0 then 'B'||abs(new.floor_number)::text else new.floor_number::text end;end if;
 if new.floor_key is null or new.floor_key !~ '^[A-Z0-9][A-Z0-9_-]{0,23}$' then raise exception 'Invalid floor key' using errcode='23514';end if;
 if tg_op='UPDATE' and (new.floor_key is distinct from old.floor_key or new.floor_number is distinct from old.floor_number) then raise exception 'Floor identity is immutable; explicit migration required' using errcode='23514';end if;
 return new;
end$$;
create or replace trigger floor_label_guard before insert or update on campus_flow.floors for each row execute function campus_geo.set_floor_key();
create table if not exists campus_geo.floor_catalog_evidence (
 id uuid primary key default gen_random_uuid(),building_id uuid not null references campus_flow.buildings(id) on delete restrict,floor_key text not null check(floor_key ~ '^[A-Z0-9][A-Z0-9_-]{0,23}$'),
 floor_label text not null,verification_state text not null check(verification_state in('OFFICIAL_VERIFIED','OPERATOR_ATTESTED','DISPUTED')),
 source_kind text not null,source_ref text not null,source_sha256 text check(source_sha256 is null or source_sha256 ~ '^[a-f0-9]{64}$'),
 recorded_at timestamptz not null default now(),unique(building_id,floor_key,source_ref)
);
create or replace trigger floor_catalog_evidence_append_only before update or delete on campus_geo.floor_catalog_evidence for each row execute function campus_flow.reject_history_mutation();
-- Content-addressed source storage may be reused for identical unlabeled
-- diagrams across explicitly identified floors, but duplicate same-floor
-- registrations are rejected. No image is ever promoted just by copying it.
do $$declare name text;begin select conname into name from pg_constraint where conrelid='campus_flow.floor_plans'::regclass and contype='u' and pg_get_constraintdef(oid)='UNIQUE (checksum_sha256)';if name is not null then execute format('alter table campus_flow.floor_plans drop constraint %I',name);end if;end$$;
create unique index if not exists floor_plan_same_floor_digest on campus_flow.floor_plans(floor_id,checksum_sha256);
create table if not exists campus_geo.floor_reconstructions (
 id uuid primary key default gen_random_uuid(),source_plan_id uuid not null references campus_flow.floor_plans(id) on delete restrict,
 version integer not null check(version>0),algorithm_version text not null,source_sha256 text not null check(source_sha256 ~ '^[a-f0-9]{64}$'),
 status text not null check(status in('HOLD','REVIEW_REQUIRED','APPROVED','REJECTED')),
 width integer not null check(width between 1 and 20000),height integer not null check(height between 1 and 20000),transform jsonb not null,
 quality jsonb not null,analysis_hash text not null check(analysis_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz not null default now(),reviewed_by uuid,reviewed_at timestamptz,is_active boolean not null default false,
 unique(source_plan_id,version),check(not is_active or (status='APPROVED' and reviewed_by is not null and reviewed_at is not null))
);
create unique index if not exists one_approved_floor_redraw on campus_geo.floor_reconstructions(source_plan_id) where is_active;
create table if not exists campus_geo.floor_vector_features (
 reconstruction_id uuid not null references campus_geo.floor_reconstructions(id) on delete restrict,ordinal integer not null,kind text not null check(kind in ('WALL','CORRIDOR','DOOR','STAIR','ELEVATOR','EXIT','ROOM_BOUNDARY')),
 geometry geometry not null check(st_srid(geometry)=0),confidence double precision not null check(confidence between 0 and 1),evidence jsonb not null,primary key(reconstruction_id,ordinal)
);
create table if not exists campus_geo.reconstruction_nodes (
 reconstruction_id uuid not null references campus_geo.floor_reconstructions(id) on delete restrict,local_key text not null,kind text not null,point geometry(Point,0) not null,
 confidence double precision not null check(confidence between 0 and 1),evidence jsonb not null,candidate_id uuid unique references campus_flow.candidates(id) on delete restrict,
 primary key(reconstruction_id,local_key)
);
create table if not exists campus_geo.reconstruction_edges (
 reconstruction_id uuid not null references campus_geo.floor_reconstructions(id) on delete restrict,local_key text not null,from_key text not null,to_key text not null,
 line geometry(LineString,0) not null,length_px double precision not null check(length_px>0),confidence double precision not null check(confidence between 0 and 1),evidence jsonb not null,
 candidate_id uuid unique references campus_flow.candidates(id) on delete restrict,
 primary key(reconstruction_id,local_key),foreign key(reconstruction_id,from_key) references campus_geo.reconstruction_nodes(reconstruction_id,local_key),foreign key(reconstruction_id,to_key) references campus_geo.reconstruction_nodes(reconstruction_id,local_key),check(from_key<>to_key)
);
create or replace trigger floor_vector_features_append_only before update or delete on campus_geo.floor_vector_features for each row execute function campus_flow.reject_history_mutation();
-- Candidate link is installed once, but vector geometry and source are immutable.
create or replace function campus_geo.guard_reconstruction_payload() returns trigger language plpgsql as $$begin
 if tg_op='DELETE' then raise exception 'Reconstruction evidence is append-only' using errcode='55000';end if;
 if (to_jsonb(new)-'candidate_id') is distinct from (to_jsonb(old)-'candidate_id') or (old.candidate_id is not null and new.candidate_id is distinct from old.candidate_id) then raise exception 'Reconstruction geometry is immutable' using errcode='55000';end if;return new;
end$$;
create or replace trigger reconstruction_nodes_immutable before update or delete on campus_geo.reconstruction_nodes for each row execute function campus_geo.guard_reconstruction_payload();
create or replace trigger reconstruction_edges_immutable before update or delete on campus_geo.reconstruction_edges for each row execute function campus_geo.guard_reconstruction_payload();
create or replace function campus_geo.guard_reconstruction_review() returns trigger language plpgsql as $$begin
 if tg_op='DELETE' then raise exception 'Reconstruction review history is append-only' using errcode='55000';end if;
 if (to_jsonb(new)-array['status','is_active','reviewed_by','reviewed_at']) is distinct from (to_jsonb(old)-array['status','is_active','reviewed_by','reviewed_at']) then raise exception 'Reconstruction analysis identity is immutable' using errcode='55000';end if;
 if old.status<>'REVIEW_REQUIRED' and (new.status<>old.status or new.reviewed_at is distinct from old.reviewed_at or new.reviewed_by is distinct from old.reviewed_by) then raise exception 'Final reconstruction review is immutable' using errcode='55000';end if;
 return new;
end$$;
create or replace trigger reconstruction_review_immutable before update or delete on campus_geo.floor_reconstructions for each row execute function campus_geo.guard_reconstruction_review();
alter table campus_flow.routing_nodes add column if not exists reconstruction_id uuid references campus_geo.floor_reconstructions(id) on delete restrict;
alter table campus_flow.routing_edges add column if not exists from_reconstruction_id uuid references campus_geo.floor_reconstructions(id) on delete restrict;
alter table campus_flow.routing_edges add column if not exists to_reconstruction_id uuid references campus_geo.floor_reconstructions(id) on delete restrict;
alter table campus_flow.spatial_scales add column if not exists reconstruction_id uuid references campus_geo.floor_reconstructions(id) on delete restrict;
create index if not exists routing_nodes_reconstruction_idx on campus_flow.routing_nodes(reconstruction_id) where reconstruction_id is not null;
create or replace function campus_geo.guard_frame_reference() returns trigger language plpgsql as $$declare f campus_geo.floor_reconstructions%rowtype;a campus_flow.routing_nodes%rowtype;b campus_flow.routing_nodes%rowtype;begin
 if tg_table_name='routing_nodes' then
  if new.reconstruction_id is not null then select * into f from campus_geo.floor_reconstructions where id=new.reconstruction_id;
   if f.source_plan_id is distinct from new.floor_plan_id or f.status<>'APPROVED' or not f.is_active or new.scope<>'INDOOR' or new.coordinate_space<>'FLOOR_IMAGE' or st_x(new.position)<0 or st_y(new.position)<0 or st_x(new.position)>f.width or st_y(new.position)>f.height then raise exception 'Node requires current approved reconstruction frame' using errcode='23514';end if;
  end if;
 elsif tg_table_name='routing_edges' then
  select * into a from campus_flow.routing_nodes where id=new.from_node_id;select * into b from campus_flow.routing_nodes where id=new.to_node_id;
  if new.from_reconstruction_id is null then new.from_reconstruction_id=a.reconstruction_id;end if;if new.to_reconstruction_id is null then new.to_reconstruction_id=b.reconstruction_id;end if;
  if new.from_reconstruction_id is distinct from a.reconstruction_id or new.to_reconstruction_id is distinct from b.reconstruction_id or (a.floor_id=b.floor_id and a.reconstruction_id is distinct from b.reconstruction_id) then raise exception 'Edge reconstruction frame mismatch' using errcode='23514';end if;
 else
  if new.reconstruction_id is not null then select * into f from campus_geo.floor_reconstructions where id=new.reconstruction_id;if f.source_plan_id is distinct from new.floor_plan_id or f.status<>'APPROVED' or not f.is_active then raise exception 'Scale reconstruction reference mismatch' using errcode='23514';end if;end if;
 end if;return new;
end$$;
create or replace trigger zz_node_reconstruction_guard before insert or update on campus_flow.routing_nodes for each row execute function campus_geo.guard_frame_reference();
create or replace trigger zz_edge_reconstruction_guard before insert or update on campus_flow.routing_edges for each row execute function campus_geo.guard_frame_reference();
create or replace trigger scale_reconstruction_guard before insert or update on campus_flow.spatial_scales for each row execute function campus_geo.guard_frame_reference();
create or replace trigger redraw_map_revision after insert or update or delete on campus_geo.floor_reconstructions for each statement execute function campus_ops.bump_map_revision();
revoke all on all tables in schema campus_geo from public;
commit;
