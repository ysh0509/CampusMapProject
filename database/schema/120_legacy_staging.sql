begin;
create schema if not exists campus_import;
revoke all on schema campus_import from public;
create table if not exists campus_import.manifests (
 id uuid primary key default gen_random_uuid(),source_sha256 text not null unique check(source_sha256 ~ '^[a-f0-9]{64}$'),source_label text not null,
 table_counts jsonb not null,status text not null default 'STAGED_ONLY' check(status='STAGED_ONLY'),staged_at timestamptz not null default now()
);
create table if not exists campus_import.records (
 manifest_id uuid not null references campus_import.manifests(id) on delete restrict,table_name text not null,source_id text not null,
 row_hash text not null check(row_hash ~ '^[a-f0-9]{64}$'),payload jsonb not null,primary key(manifest_id,table_name,source_id)
);
create or replace trigger legacy_manifests_append_only before update or delete on campus_import.manifests for each row execute function campus_flow.reject_history_mutation();
create or replace trigger legacy_records_append_only before update or delete on campus_import.records for each row execute function campus_flow.reject_history_mutation();
revoke all on all tables in schema campus_import from public;
commit;
