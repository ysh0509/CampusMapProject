# CAMPUS FLOW Phase 0 system analysis

## 1. Current project structure

The application is a static, browser-rendered HTML/CSS/ES-module project.
Public campus pages live under `html/campus` and `js/campus`; administrator
pages and direct data access live under `html/admin` and `js/admin`. A standalone
Python/OpenCV/Ultralytics service in `vision/spatial_topview.py` provides camera
top-view and obstacle-draft analysis. There is no package manifest, application
server, migration runner, or automated test harness.

## 2. Current database schema

Only `sql/indoor_spatial_schema.sql` is versioned. It creates
`indoor_obstacle_maps`, `indoor_spatial_spaces`, and `indoor_room_spaces`, while
assuming many unversioned tables already exist remotely. Code references at
least `buildings`, `floors`, `indoor_nodes`, `indoor_edges`, `outdoor_nodes`,
`outdoor_edges`, `transfer_edges`, `node_status`, `occupancy_events`,
`navigation_elements`, camera/hardware tables, `admin_users`, and `admin_logs`.
The repository therefore cannot recreate or validate its own database.

## 3. Database technical debt

- Browser modules issue unrestricted table-level CRUD calls and duplicate query
  shapes across pages.
- Indoor, outdoor, and transfer graphs use separate tables and incompatible IDs;
  integration depends on runtime `in_`/`out_` string prefixes.
- Indoor pixel coordinates, local coordinates, WGS84 points, and metres are not
  represented by an explicit coordinate-space model.
- `floors.scale` is overwritten in place, so the source measurement, confidence,
  approver, history, and geometry-recalculation lineage are lost.
- Static topology and live state are mixed: route costs look for congestion on
  edge objects while realtime updates are stored and subscribed as node status.
- Candidate generation, human decisions, generator versions, processing jobs,
  and dataset versions have no durable schema.
- Existing RLS policies grant every authenticated user full write access to
  indoor spatial tables; application roles are checked separately in clients.
- The ignored root environment includes a service-role variable. It must remain
  server-only and must never be injected into browser `window.__ENV`.

## 4. Routing engine

`graph_manager.js` loads five tables, normalizes IDs, duplicates reverse edges,
and builds adjacency/edge maps in the browser. `pathfinder.js` implements A*
with three hard-coded profiles (`optimal`, `fastest`, `stairs_avoid`). The open
set is scanned linearly, algorithm/profile/version metadata is not returned,
WGS84 distance uses a rough constant, and cross-coordinate-space heuristics fall
back to zero. `pathWorker.js` is reusable as an execution boundary, but the
graph object contains `Map` instances and needs explicit serialization tests.

## 5. Indoor map

Floors store an image URL and mutable scale. Nodes use normalized x/y values;
edges generally draw straight node-to-node lines and do not retain curved indoor
geometry. Room polygons and obstacle drafts were added later through separate
tables. The vision service correctly treats monocular output as a draft, but the
UI can save it with `is_confirmed: true` after a single checkbox rather than an
append-only review decision.

## 6. Outdoor map

Leaflet renders WGS84 nodes and optional `path_points` polylines. Admin tools can
directly insert, edit, and delete confirmed nodes/edges; there is no candidate
queue. Distance computation approximates latitude/longitude deltas and elevation
direction is inconsistently derived.

## 7. Congestion system

`occupancy_events` retains camera observations and `node_status` exposes a latest
level. Public routing subscribes to node changes, but only refreshes labels;
edge costs are not updated from those events. Edge-table changes trigger an
immediate route calculation with no threshold, cooldown, route-deviation state,
or oscillation protection.

## 8. Reusable modules

- `graph_manager.js`: legacy data extraction and normalization reference.
- `pathfinder.js`: baseline A* behavior and profile regression oracle.
- `renderer.js`: curved `path_points` rendering.
- `pathWorker.js`: asynchronous route-computation boundary.
- Floor-plan editor coordinate conversion and image overlay logic.
- `spatial_topview.py`: calibrated person projection and draft detection service.
- Supabase Auth sign-in and audit logging concepts, subject to server/RLS hardening.

## 9. Replace or retire

- Retire duplicate files `map_outdoor1.js` and `admin_indoor_copy.js` after parity
  checks.
- Replace generic `adminApi.js` CRUD exports with domain repositories/services.
- Replace direct confirmed-node/edge writes with candidate review commands.
- Replace the split graph persistence model with unified routing entities and an
  explicit entrance transfer relation.
- Replace mutable scale and implicit coordinate conversions with versioned scale
  and alignment records.
- Rework client-only role enforcement; RLS/server-side authorization must be the
  final enforcement point.

## 10. New schema draft

The Phase 1 SQL defines these groups in the isolated `campus_flow` schema:

- Place: campuses, buildings, floors, spaces, entrances.
- Map/geometry: map sources, floor plans, detected features, alignments, scales.
- Static graph: unified routing nodes and routing edges with source coordinates.
- Review workflow: generator versions, jobs, candidates, append-only decisions.
- Dynamic state: congestion observations and current edge state.
- Governance: data versions, admin principals, append-only audit events.

Confirmed graph records require approval metadata. Candidate promotion is
guarded, and feedback/audit histories cannot be updated or deleted.

## 11. Expected change by phase

1. Phase 1: versioned domain schema and invariants (this change).
2. Phase 2: local PostgreSQL/PostGIS runtime, seed fixtures, legacy copy adapters,
   authentication bootstrap, RLS, and schema/migration tests.
3. Phase 3: stable graph DTO, routing profiles, deterministic baseline tests.
4. Phase 4: outdoor candidate generators, simplification, edge polylines, review.
5. Phase 5: versioned floor-plan ingestion/analysis/alignment/scale and indoor candidates.
6. Phase 6: entrance transfer validation and integrated graph tests.
7. Phase 7: algorithm strategy interface, dynamic costs, reroute threshold/cooldown.
8. Phase 8: regression suite, failure states, security and integrity validation.
9. Phase 9: reviewed Supabase schema, migration, rollback, and validation SQL only.

## 12. Primary risks

- The actual remote legacy schema is not reproducible from the repository, so
  migration mapping must be validated against a user-provided schema-only dump.
- Legacy IDs overlap across graph scopes and cannot be copied without a durable
  ID mapping table.
- Existing indoor scales may mix px/m, normalized coordinates, and already
  converted metre distances.
- Some source files contain corrupted Korean comments/strings, increasing the
  risk of accidental behavior changes.
- Client-side direct writes and broad legacy RLS must coexist safely until cutover.
- PostGIS availability and exposed-schema configuration must be proven locally
  before any deployment artifact is prepared.
