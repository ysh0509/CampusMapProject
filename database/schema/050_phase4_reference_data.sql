begin;

set search_path = campus_flow, public;

insert into generator_versions (
  id, generator_key, version, algorithm, feature_schema, parameters
)
values
  (
    '21000000-0000-0000-0000-000000000001',
    'OUTDOOR_NODE_GENERATOR',
    'OUTDOOR_NODE_GENERATOR_V1',
    'PATH_ENDPOINT_TURN_INTERSECTION',
    '{"inputs":["WGS84_LINESTRING"],"signals":["PATH_ENDPOINT","DIRECTION_CHANGE","INTERSECTION"]}'::jsonb,
    '{"turn_threshold_deg":24,"merge_distance_m":6,"promotion":"HUMAN_APPROVAL_REQUIRED"}'::jsonb
  ),
  (
    '21000000-0000-0000-0000-000000000002',
    'OUTDOOR_EDGE_GENERATOR',
    'OUTDOOR_EDGE_GENERATOR_V1',
    'USER_SELECTED_NODE_PAIR',
    '{"inputs":["TWO_APPROVED_OUTDOOR_NODES"],"geometry_modes":["DIRECT","OSM_PATH"],"output":"WGS84_LINESTRING"}'::jsonb,
    '{"automatic_batch_generation":false,"preserve_osm_intermediate_points":true,"promotion":"HUMAN_APPROVAL_REQUIRED"}'::jsonb
  )
on conflict (generator_key, version) do update
set algorithm = excluded.algorithm,
    feature_schema = excluded.feature_schema,
    parameters = excluded.parameters;

commit;
