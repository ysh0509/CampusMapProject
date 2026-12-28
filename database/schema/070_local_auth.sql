begin;
-- Separate credentials from the domain and from the generic table inspector.
create schema if not exists campus_auth;
revoke all on schema campus_auth from public;
create table if not exists campus_auth.credentials (
  principal_id uuid primary key references campus_flow.admin_principals(id) on delete restrict,
  password_hash text not null check (password_hash ~ '^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$'),
  generation bigint not null default 1 check (generation > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
revoke all on table campus_auth.credentials from public;
comment on table campus_auth.credentials is 'Local password verifiers only; never accessible from the public map, compatibility adapter, or table inspector.';
commit;
