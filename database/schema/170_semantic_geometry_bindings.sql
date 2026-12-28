begin;
-- Display geometry is a separate, typed derivative; observed geometry remains
-- immutable and is the sole boundary source for routing/room association.
create or replace function campus_geo.validated_display_geometry(raw geometry, candidate geometry) returns geometry
language plpgsql immutable strict as $$
begin
 if geometrytype(raw)<>'POLYGON' or geometrytype(candidate)<>'POLYGON' or st_srid(raw)<>0 or st_srid(candidate)<>0 or not st_isvalid(raw) or not st_isvalid(candidate) or st_area(raw)<=0 or st_area(candidate)<=0 then return null;end if;
 if st_hausdorffdistance(st_boundary(raw),st_boundary(candidate))>14 or st_area(st_symdifference(raw,candidate))/st_area(raw)>.06 then return null;end if;
 return candidate;
end$$;
alter table campus_geo.floor_vector_features add column if not exists display_geometry geometry(Polygon,0);
alter table campus_geo.reconstruction_nodes add column if not exists room_feature_ordinal integer;
alter table campus_flow.routing_nodes add column if not exists room_feature_ordinal integer;
do $$begin
 if not exists(select 1 from pg_constraint where conrelid='campus_geo.floor_vector_features'::regclass and conname='floor_vector_display_valid_ck') then
  alter table campus_geo.floor_vector_features add constraint floor_vector_display_valid_ck check(display_geometry is null or (kind in('CORRIDOR','ROOM_BOUNDARY') and campus_geo.validated_display_geometry(geometry,display_geometry) is not null));
 end if;
 if not exists(select 1 from pg_constraint where conrelid='campus_geo.reconstruction_nodes'::regclass and conname='reconstruction_node_room_fk') then
  alter table campus_geo.reconstruction_nodes add constraint reconstruction_node_room_fk foreign key(reconstruction_id,room_feature_ordinal) references campus_geo.floor_vector_features(reconstruction_id,ordinal);
  alter table campus_geo.reconstruction_nodes add constraint reconstruction_node_room_kind_ck check(room_feature_ordinal is null or kind='ROOM_DOOR');
 end if;
 if not exists(select 1 from pg_constraint where conrelid='campus_flow.routing_nodes'::regclass and conname='routing_node_room_fk') then
  alter table campus_flow.routing_nodes add constraint routing_node_room_fk foreign key(reconstruction_id,room_feature_ordinal) references campus_geo.floor_vector_features(reconstruction_id,ordinal);
  alter table campus_flow.routing_nodes add constraint routing_node_room_kind_ck check(room_feature_ordinal is null or (reconstruction_id is not null and kind='ROOM_DOOR'));
 end if;
end$$;
create or replace function campus_geo.guard_routing_room_binding() returns trigger language plpgsql as $$
declare g geometry;
begin
 if tg_op='UPDATE' and new.room_feature_ordinal is distinct from old.room_feature_ordinal then raise exception 'Room-feature node binding requires a new reviewed node' using errcode='23514';end if;
 if new.room_feature_ordinal is null then return new;end if;
 select f.geometry into g from campus_geo.floor_vector_features f where f.reconstruction_id=new.reconstruction_id and f.ordinal=new.room_feature_ordinal and f.kind='ROOM_BOUNDARY';
 if not found or geometrytype(g)<>'POLYGON' or not st_isvalid(g) or not st_dwithin(new.position,st_boundary(g),20) then raise exception 'Routing room node is not bound to an observed room boundary' using errcode='23514';end if;
 return new;
end$$;
create or replace trigger routing_room_feature_guard before insert or update of room_feature_ordinal,position,reconstruction_id on campus_flow.routing_nodes for each row execute function campus_geo.guard_routing_room_binding();
create index if not exists routing_node_room_idx on campus_flow.routing_nodes(reconstruction_id,room_feature_ordinal) where room_feature_ordinal is not null;
create or replace function campus_geo.guard_room_review_binding() returns trigger language plpgsql as $$
declare f record; n record;
begin
 if new.decision<>'APPROVED' then return new;end if;
 select v.kind,v.geometry,r.status,r.is_active,p.floor_id into f from campus_geo.floor_vector_features v join campus_geo.floor_reconstructions r on r.id=v.reconstruction_id join campus_flow.floor_plans p on p.id=r.source_plan_id where v.reconstruction_id=new.reconstruction_id and v.ordinal=new.feature_ordinal;
 if not found or f.kind<>'ROOM_BOUNDARY' or geometrytype(f.geometry)<>'POLYGON' or not st_isvalid(f.geometry) or f.status<>'APPROVED' or not f.is_active then raise exception 'Reviewed room must belong to the active valid reconstruction' using errcode='23514';end if;
 if new.door_node_id is null then return new;end if;
 select * into n from campus_flow.routing_nodes where id=new.door_node_id and floor_id=f.floor_id and reconstruction_id=new.reconstruction_id and kind in('ROOM_DOOR','ENTRANCE') and is_active and approved_at is not null and approved_by is not null;
 if not found or (n.room_feature_ordinal is not null and n.room_feature_ordinal<>new.feature_ordinal) or not st_dwithin(n.position,st_boundary(f.geometry),20) then raise exception 'Door node does not bind to reviewed room' using errcode='23514';end if;
 if not exists(select 1 from campus_flow.routing_edges e where e.is_active and e.approved_at is not null and e.approved_by is not null and e.scope='INDOOR' and (e.from_node_id=n.id or e.to_node_id=n.id)) then raise exception 'Door has no approved indoor connection' using errcode='23514';end if;
 return new;
end$$;
create or replace trigger floor_room_review_binding_guard before insert on campus_geo.floor_room_reviews for each row execute function campus_geo.guard_room_review_binding();
commit;
