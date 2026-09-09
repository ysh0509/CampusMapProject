# CAMPUS FLOW Phase 1 domain model

## Boundaries and rules

The new model separates place entities, source geometry, confirmed routing
topology, dynamic route state, automated proposals, and governance history.
`spaces` are destinations/areas; `routing_nodes` are traversal points. Entrances
connect indoor and outdoor nodes without conflating either node with a building
or room.

All confirmed nodes and edges carry `approved_at` and `approved_by`. Automated
output enters `candidates` only. A candidate may reference a confirmed routing
entity only after its state becomes `APPROVED` or `MODIFIED`, and every decision
is preserved in append-only `candidate_decisions` with its generator version.

Static edge fields (`distance_m`, accessibility, slope, geometry, base cost) are
kept in `routing_edges`. Volatile congestion and restrictions are kept in
`route_edge_state`, backed by time-series `congestion_observations`.

## Coordinate and scale policy

- Outdoor geometry uses WGS84 / SRID 4326.
- Indoor confirmed geometry uses a building-local or floor-image coordinate
  space declared on every node/edge.
- Original pixel/map coordinates are retained in JSON alongside normalized
  PostGIS geometry, enabling recalculation after alignment or scale changes.
- Scale and alignment are immutable versioned records with confidence and human
  approval rather than mutable columns on `floors`.

## Legacy mapping contract for Phase 2

| Legacy source | New target | Required treatment |
| --- | --- | --- |
| `buildings` | `campus_flow.buildings` | Add campus and stable code; retain ID mapping. |
| `floors` | `floors`, `floor_plans`, `spatial_scales` | Split image and mutable scale into versions. |
| `indoor_room_spaces` | `spaces` | Convert polygon without changing source coordinates. |
| `outdoor_nodes` / `indoor_nodes` | `routing_nodes` | Preserve scope and source IDs in migration map. |
| `outdoor_edges` / `indoor_edges` | `routing_edges` | Normalize direction/type and preserve full polylines. |
| `transfer_edges` | `entrances` plus transfer `routing_edges` | Validate indoor/outdoor endpoints. |
| `occupancy_events` | `congestion_observations` | Map observations to edges through reviewed rules. |
| `node_status` | derived edge state | Do not silently reinterpret node congestion as edge cost. |
| obstacle/spatial tables | floor-plan features/jobs/candidates | Existing confirmed rows require provenance review. |
| `admin_users` / `admin_logs` | principals/audit events | Keep auth passwords in the auth provider; preserve logs. |

Unknown legacy columns must not be guessed in executable migration SQL. Phase 2
requires a schema-only dump (no secrets or row data) or a local database snapshot
before the mapping migration can be finalized.
