# CAMPUS FLOW Phase 3 routing baseline

## Outcome

The legacy browser routing entry point remains `findPath(graph, start, goal,
profile)` and still returns an array of node IDs. A new `findRoute` API now
returns the same path together with deterministic execution metadata:

- routing profile;
- algorithm (`astar` or `dijkstra`);
- engine version (`ROUTING_ENGINE_V1`);
- accumulated cost;
- visited-node count;
- explicit found/not-found state.

The web worker forwards this metadata without changing existing callers that
only read `path`, `mode`, and `error`.

## Correctness rules

- Prefixed string IDs such as `out_12` and `in_31` are resolved without numeric
  coercion.
- Outdoor estimates use Haversine distance rather than a fixed degrees-to-metres
  multiplier.
- Indoor image coordinates are not assumed to be metres. An indoor heuristic is
  used only for approved building-local/metre coordinates on the same floor.
- Cross-floor and indoor/outdoor heuristic estimates are zero until an explicit
  transfer relation supplies the topology.
- Fixed-cost transit edges disable the geometric heuristic so A* remains
  equivalent to Dijkstra for route optimality.
- Queue ordering is deterministic, and the legacy linear scan was replaced by a
  binary minimum heap.

## Regression coverage

The routing contract checks legacy return compatibility, prefixed node IDs,
stairs avoidance, A*/Dijkstra parity, cross-floor isolation, and rejection of
unscaled floor-image coordinates as metric coordinates.

## Deferred work

This phase does not promote candidates, mutate remote Supabase data, or introduce
live rerouting. Outdoor generation belongs to Phase 4; floor-plan ingestion,
alignment, scale review, and indoor door-node candidates belong to Phase 5.
