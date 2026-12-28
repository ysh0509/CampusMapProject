begin;
-- Orthogonal, append-only reviews: approving a congestion sample must never
-- remove an independently imposed closure. Expired newer reviews do not revive
-- a superseded older review. Current route state is a read-time projection.
create table if not exists campus_ops.route_reviews (
 id bigint generated always as identity primary key,
 edge_id uuid not null references campus_flow.routing_edges(id) on delete restrict,
 review_kind text not null check(review_kind in ('CONGESTION','RESTRICTION')),
 occupancy_event_id bigint references campus_ops.occupancy_events(id) on delete restrict,
 restriction text check(restriction in ('OPEN','RESTRICTED','CLOSED')),
 value double precision not null default 0 check(value between 0 and 1),
 effective_from timestamptz not null default now(),effective_until timestamptz not null,
 reviewer_id uuid not null references campus_flow.admin_principals(id) on delete restrict,
 reason text not null,check(effective_until>effective_from),
 check((review_kind='CONGESTION' and occupancy_event_id is not null and restriction is null) or (review_kind='RESTRICTION' and occupancy_event_id is null and restriction is not null))
);
create index if not exists route_reviews_latest on campus_ops.route_reviews(edge_id,review_kind,id desc);
create or replace trigger route_reviews_append_only before update or delete on campus_ops.route_reviews for each row execute function campus_flow.reject_history_mutation();
revoke all on campus_ops.route_reviews from public;
create or replace view campus_ops.current_route_reviews as
 select * from (select distinct on(edge_id,review_kind) * from campus_ops.route_reviews where effective_from<=now() order by edge_id,review_kind,id desc) latest where effective_until>now();
revoke all on campus_ops.current_route_reviews from public;
commit;
