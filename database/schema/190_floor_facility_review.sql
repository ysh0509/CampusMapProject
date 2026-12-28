begin;
-- Unverified printed symbols are geometry evidence, never a route permission.
do $$declare n text;begin
 select conname into n from pg_constraint where conrelid='campus_geo.floor_vector_features'::regclass and contype='c' and pg_get_constraintdef(oid) like '%WALL%CORRIDOR%DOOR%';
 if n is not null then execute format('alter table campus_geo.floor_vector_features drop constraint %I',n);end if;
 if not exists(select 1 from pg_constraint where conrelid='campus_geo.floor_vector_features'::regclass and conname='floor_vector_kind_v2_ck') then
  alter table campus_geo.floor_vector_features add constraint floor_vector_kind_v2_ck check(kind in('WALL','CORRIDOR','DOOR','STAIR','ELEVATOR','EXIT','ROOM_BOUNDARY','RESTROOM','FACILITY_UNKNOWN'));
 end if;
end$$;
create table if not exists campus_geo.floor_facility_reviews(
 id bigint generated always as identity primary key,reconstruction_id uuid not null,feature_ordinal int not null,
 decision text not null check(decision in('APPROVED','REJECTED')),facility_type text check(facility_type in('EXIT','STAIR','ELEVATOR','RESTROOM','OTHER')),
 label text,node_id uuid references campus_flow.routing_nodes(id) on delete restrict,reviewer_id uuid not null,reason text not null,reviewed_at timestamptz not null default now(),
 foreign key(reconstruction_id,feature_ordinal) references campus_geo.floor_vector_features(reconstruction_id,ordinal),
 check((decision='APPROVED' and facility_type is not null and label is not null and length(label) between 1 and 100) or (decision='REJECTED' and facility_type is null and label is null and node_id is null))
);
create index if not exists floor_facility_latest_idx on campus_geo.floor_facility_reviews(reconstruction_id,feature_ordinal,id desc);
create or replace view campus_geo.current_facility_reviews as select * from (select distinct on(reconstruction_id,feature_ordinal) * from campus_geo.floor_facility_reviews order by reconstruction_id,feature_ordinal,id desc) x where decision='APPROVED';
create or replace function campus_geo.guard_facility_review_binding() returns trigger language plpgsql as $$
declare f record;n record;
begin
 select v.kind,v.geometry,r.status,r.is_active,p.floor_id into f from campus_geo.floor_vector_features v join campus_geo.floor_reconstructions r on r.id=v.reconstruction_id join campus_flow.floor_plans p on p.id=r.source_plan_id where v.reconstruction_id=new.reconstruction_id and v.ordinal=new.feature_ordinal;
 if not found or f.kind not in('EXIT','STAIR','ELEVATOR','RESTROOM','FACILITY_UNKNOWN') or geometrytype(f.geometry)<>'POINT' or f.status<>'APPROVED' or not f.is_active then raise exception 'Facility must bind to current approved reconstruction symbol' using errcode='23514';end if;
 if new.decision<>'APPROVED' or new.node_id is null then return new;end if;
 select * into n from campus_flow.routing_nodes where id=new.node_id and floor_id=f.floor_id and reconstruction_id=new.reconstruction_id and is_active and approved_at is not null and approved_by is not null;
 if not found or not st_dwithin(n.position,f.geometry,36) or not(case new.facility_type when 'EXIT' then n.kind='ENTRANCE' when 'STAIR' then n.kind='STAIR' when 'ELEVATOR' then n.kind='ELEVATOR' when 'RESTROOM' then n.kind in('ROOM_DOOR','ENTRANCE') else true end) then raise exception 'Facility node not bound to symbol and type' using errcode='23514';end if;
 if not exists(select 1 from campus_flow.routing_edges e where e.is_active and e.approved_at is not null and e.approved_by is not null and e.scope='INDOOR' and (e.from_node_id=n.id or e.to_node_id=n.id)) then raise exception 'Facility node has no approved indoor connection' using errcode='23514';end if;
 return new;
end$$;
create or replace trigger facility_review_binding_guard before insert on campus_geo.floor_facility_reviews for each row execute function campus_geo.guard_facility_review_binding();
create or replace trigger facility_reviews_append_only before update or delete on campus_geo.floor_facility_reviews for each row execute function campus_flow.reject_history_mutation();
create or replace trigger facility_review_map_revision after insert on campus_geo.floor_facility_reviews for each statement execute function campus_ops.bump_map_revision();
revoke all on campus_geo.floor_facility_reviews,campus_geo.current_facility_reviews from public;
commit;
