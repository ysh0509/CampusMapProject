begin;

create extension if not exists postgis;
create extension if not exists pgcrypto;
create extension if not exists citext;

create schema if not exists campus_flow;

comment on schema campus_flow is
  'CAMPUS FLOW v2 domain model. Legacy public tables remain unchanged during phased migration.';

commit;
