# CAMPUS FLOW Phase 2 local database validation

## Runtime

- Docker Engine: 29.1.5
- Container: `campus-flow-phase1-db`
- Image: `postgis/postgis:17-3.5-alpine`
- PostgreSQL: 17
- PostGIS: 3.5.7
- Host binding: `127.0.0.1:55432` only
- Restart policy: `unless-stopped`
- Persistent volume: `campus-flow-phase1-data`

The runtime password was generated for this local container process and was not
written to tracked files. Administrative validation uses `docker exec` over the
container-local PostgreSQL socket. The reproducible Compose definition requires
the developer to provide `CAMPUS_FLOW_DB_PASSWORD` explicitly.

## Applied schema

All four ordered schema files applied successfully to a fresh PostGIS database.
The resulting `campus_flow` schema contains 21 base tables and 13 enum types.
No legacy `public` tables or remote Supabase resources were read or modified.

## Live integration checks

`database/tests/phase1-integration.sql` passed the following checks inside a
single rolled-back transaction:

1. Required table inventory and PostGIS extension.
2. Candidate creation without implicit graph promotion.
3. Rejection of direct `CANDIDATE` to `APPROVED` status bypass.
4. Successful approval through `record_candidate_decision`.
5. Promotion reference allowed only after approval.
6. Rejection of an outdoor WGS84 node with an invalid SRID.
7. Rejection of candidate-decision updates.
8. Rejection of audit-event deletion.
9. Separation of static routing fields from dynamic edge costs.

After rollback, the test campus, candidate, and audit-event counts were all
zero. This confirms the validation is repeatable and does not pollute the local
development database.

## Remaining Phase 2 dependency

Legacy migration cannot be made executable safely until a schema-only dump of
the current database is available. The repository does not define most legacy
tables, and the remote Supabase project must not be queried or changed for this
work. The next migration step therefore requires a local schema dump or an
equivalent user-provided definition of the legacy tables and constraints.
