# Supabase deployment artifacts

The following reviewed files are intentionally generated in Phase 9, after
local migration and integrity tests pass:

- `final_schema.sql`
- `migration_from_legacy.sql`
- `rollback.sql`
- `validation.sql`

Nothing in this directory is executed automatically, and Codex must not connect
to or mutate the remote Supabase database.
