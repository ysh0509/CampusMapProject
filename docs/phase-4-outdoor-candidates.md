# CAMPUS FLOW Phase 4 outdoor candidate validation

## Implemented flow

1. The loopback-only validation server imports walkable OpenStreetMap ways for
   the current map extent through Overpass. Every external collection is stored
   as an append-only `map_sources` version with normalized `map_source_paths`.
2. `OUTDOOR_NODE_GENERATOR_V1` calculates geometric intersections between the
   collected paths. A map double-click can add a path-snapped manual candidate.
   Neither flow inserts confirmed graph nodes directly.
3. Each approval or rejection is recorded through the append-only candidate
   decision function. Approved or modified node candidates are then promoted to
   `routing_nodes` in the same local transaction.
4. `OUTDOOR_EDGE_GENERATOR_V1` groups approved nodes by their source path and
   proposes the complete intermediate coordinate sequence as a curved
   `LineString` edge.
5. Approved edge candidates are promoted to `routing_edges`; rejected candidates
   remain available as generator feedback.

## Local Admin page

The validation console is available at:

`/html/admin/local/outdoor_candidate_validation.html`

It uses the existing desktop Admin operations shell and exposes the current
phase, generator inputs, geometry preview, queue counts, candidate evidence,
approval/rejection actions, disabled-action reasons, recent jobs, risks, and
local-only guardrails.

The geometry preview uses OpenStreetMap raster tiles as geographic context and
projects the persisted Overpass paths, node candidates, and curved edge
candidates directly from WGS84 coordinates. JSON entry remains an advanced
diagnostic fallback, not the normal administrator workflow.

## Security and approval boundary

- The server binds to a loopback address only.
- Every mutation requires the `X-Local-Validation: true` confirmation header.
- No remote Supabase URL, credential, client, or mutation is used.
- A generated candidate cannot become confirmed topology without an append-only
  human decision.
- Confirmed writes and review outcomes create audit records.
- Input coordinates are limited to the configured Seoul validation envelope and
  request bodies are size-limited.

## Validation result

The local smoke flow generated four node candidates, approved and promoted all
four, generated two curved edge candidates, approved one, and rejected one. The
approved edge retained four source coordinates. This data is marked by Phase 4
generator versions and `SMOKE-*` source path IDs in the local database only.

## Known limitation

OpenStreetMap coverage may omit private campus walkways, ramps, and entrances.
Those gaps require path-snapped manual candidates or later reviewed sources;
they are never silently promoted into confirmed routing topology.
