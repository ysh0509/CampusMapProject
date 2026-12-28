begin;
alter table campus_geo.floor_vector_features add column if not exists candidate_label text;
alter table campus_geo.floor_vector_features add column if not exists label_confidence double precision check(label_confidence is null or label_confidence between 0 and 1);
alter table campus_geo.floor_vector_features add column if not exists label_anchor geometry(Point,0);
create table if not exists campus_geo.floor_room_reviews (
 id bigint generated always as identity primary key,reconstruction_id uuid not null,feature_ordinal integer not null,
 decision text not null check(decision in ('APPROVED','REJECTED')),label text,door_node_id uuid references campus_flow.routing_nodes(id) on delete restrict,
 reviewer_id uuid not null,reason text not null,reviewed_at timestamptz not null default now(),
 foreign key(reconstruction_id,feature_ordinal) references campus_geo.floor_vector_features(reconstruction_id,ordinal),
 check(decision='REJECTED' or (label is not null and length(label) between 1 and 100))
);
create index if not exists latest_room_review_idx on campus_geo.floor_room_reviews(reconstruction_id,feature_ordinal,id desc);
create or replace trigger room_reviews_append_only before update or delete on campus_geo.floor_room_reviews for each row execute function campus_flow.reject_history_mutation();
create or replace view campus_geo.current_room_reviews as select * from (select distinct on(reconstruction_id,feature_ordinal) * from campus_geo.floor_room_reviews order by reconstruction_id,feature_ordinal,id desc) x where decision='APPROVED';
create or replace trigger room_review_map_revision after insert on campus_geo.floor_room_reviews for each statement execute function campus_ops.bump_map_revision();
revoke all on campus_geo.floor_room_reviews,campus_geo.current_room_reviews from public;
commit;
