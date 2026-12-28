begin;
-- Transactional revision registry for the public, approved map projection.
-- Statement-level triggers avoid per-row counter updates on bulk inserts.
create table if not exists campus_ops.map_revision (
 singleton boolean primary key default true check(singleton),version bigint not null default 1 check(version>0),updated_at timestamptz not null default now()
);
insert into campus_ops.map_revision(singleton) values(true) on conflict(singleton) do nothing;
create or replace function campus_ops.bump_map_revision() returns trigger language plpgsql as $$begin
 update campus_ops.map_revision set version=version+1,updated_at=now() where singleton;return null;
end$$;
create or replace trigger public_revision_building after insert or update or delete or truncate on campus_flow.buildings for each statement execute function campus_ops.bump_map_revision();
create or replace trigger public_revision_floor after insert or update or delete or truncate on campus_flow.floors for each statement execute function campus_ops.bump_map_revision();
create or replace trigger public_revision_plan after insert or update or delete or truncate on campus_flow.floor_plans for each statement execute function campus_ops.bump_map_revision();
create or replace trigger public_revision_node after insert or update or delete or truncate on campus_flow.routing_nodes for each statement execute function campus_ops.bump_map_revision();
create or replace trigger public_revision_edge after insert or update or delete or truncate on campus_flow.routing_edges for each statement execute function campus_ops.bump_map_revision();
create or replace trigger public_revision_review after insert or update or delete or truncate on campus_ops.route_reviews for each statement execute function campus_ops.bump_map_revision();
revoke all on campus_ops.map_revision from public;
commit;
