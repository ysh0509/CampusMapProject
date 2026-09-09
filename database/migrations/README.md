# Migrations

Forward-only local migrations begin in Phase 2 after the Phase 1 schema has
been reviewed. Legacy data must be copied, validated, and switched over without
dropping the existing `public` tables. Remote migrations are prohibited during
development.
