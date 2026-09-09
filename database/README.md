# CAMPUS FLOW database

This directory is the source of truth for the rebuilt data model. Phase 1
defines the model and Phase 2 adds the reproducible local PostGIS runtime. It
does not connect to or mutate the remote Supabase project.

## Layout

- `schema/`: ordered, fresh-database schema files for local PostgreSQL/PostGIS.
- `local/`: loopback-only Docker Compose definition for local development.
- `migrations/`: forward migrations added from Phase 2 onward.
- `seed/`: deterministic local development and regression fixtures.
- `tests/`: static and live PostgreSQL schema contracts.
- `supabase/`: reviewed deployment artifacts generated in Phase 9 only.

Apply the Phase 1 schema to a disposable local database in lexical order:

```text
database/schema/001_extensions.sql
database/schema/010_core_domain.sql
database/schema/020_workflow_and_runtime.sql
database/schema/030_invariants.sql
```

The new objects live in the `campus_flow` schema so the current `public`
legacy tables remain untouched during migration. No file in this directory is
automatically executed against a remote database.
