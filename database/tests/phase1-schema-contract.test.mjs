import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const schemaFiles = [
  'database/schema/001_extensions.sql',
  'database/schema/010_core_domain.sql',
  'database/schema/015_service_scope_and_time.sql',
  'database/schema/020_workflow_and_runtime.sql',
  'database/schema/030_invariants.sql',
  'database/schema/035_service_area_invariants.sql',
  'database/schema/040_dongguk_seoul_reference_data.sql',
  'database/schema/050_phase4_reference_data.sql'
  ,'database/schema/060_phase4_osm_collections.sql'
  ,'database/schema/070_local_auth.sql'
  ,'database/schema/080_local_operations.sql'
];

const readSchema = async () => (await Promise.all(
  schemaFiles.map((file) => readFile(file, 'utf8'))
)).join('\n');

test('Phase 1 schema defines every required domain boundary', async () => {
  const sql = await readSchema();
  const requiredTables = [
    'campuses', 'service_areas', 'buildings', 'floors', 'spaces', 'entrances',
    'routing_nodes', 'routing_edges', 'map_sources', 'map_source_paths', 'floor_plans',
    'floor_alignments', 'spatial_scales', 'generator_versions',
    'processing_jobs', 'candidates', 'candidate_decisions',
    'congestion_observations', 'route_edge_state', 'data_versions',
    'admin_principals', 'audit_events'
  ];

  for (const table of requiredTables) {
    assert.match(sql, new RegExp(`create table ${table}\\s*\\(`, 'i'), table);
  }
});

test('candidate lifecycle cannot bypass a matching decision', async () => {
  const sql = await readSchema();
  assert.match(sql, /'CANDIDATE', 'APPROVED', 'REJECTED', 'MODIFIED', 'ARCHIVED'/);
  assert.match(sql, /create or replace function record_candidate_decision/i);
  assert.match(sql, /candidate_decision_state_guard/i);
  assert.match(sql, /candidate_decisions_append_only/i);
});

test('static topology and dynamic edge state are separate', async () => {
  const sql = await readSchema();
  const routingEdgeBody = sql.match(/create table routing_edges\s*\(([\s\S]*?)\n\);/i)?.[1] ?? '';
  const edgeStateBody = sql.match(/create table route_edge_state\s*\(([\s\S]*?)\n\);/i)?.[1] ?? '';
  assert.doesNotMatch(routingEdgeBody, /congestion_cost/i);
  assert.match(edgeStateBody, /congestion_cost/i);
  assert.match(edgeStateBody, /dynamic_restriction_cost/i);
});

test('Dongguk Seoul reference scope is explicit and congestion remains deferred', async () => {
  const sql = await readSchema();
  assert.match(sql, /'DGU-SEOUL'/);
  assert.match(sql, /'필동'/);
  assert.match(sql, /'장충동'/);
  assert.doesNotMatch(sql, /장출동/);
  assert.match(sql, /DGU-SEOUL-B032/);
  assert.match(sql, /Real-time congestion enhancement is outside the current implementation scope/);
});

test('timestamps store instants and convert through the campus timezone', async () => {
  const sql = await readSchema();
  assert.match(sql, /timezone text not null default 'Asia\/Seoul'/);
  assert.match(sql, /local_timestamp_to_utc/i);
  assert.match(sql, /utc_timestamp_to_local/i);
  const compose = await readFile('database/local/compose.yaml', 'utf8');
  assert.match(compose, /timezone=UTC/);
});

test('deployment SQL is explicitly deferred until Phase 9', async () => {
  const readme = await readFile('database/supabase/README.md', 'utf8');
  for (const artifact of [
    'final_schema.sql', 'migration_from_legacy.sql', 'rollback.sql', 'validation.sql'
  ]) {
    assert.match(readme, new RegExp(artifact.replace('.', '\\.')));
  }
  assert.match(readme, /Phase 9/);
});

test('Phase 4 generators are versioned and require human approval', async () => {
  const sql = await readSchema();
  assert.match(sql, /OUTDOOR_NODE_GENERATOR_V1/);
  assert.match(sql, /OUTDOOR_EDGE_GENERATOR_V1/);
  assert.match(sql, /HUMAN_APPROVAL_REQUIRED/);
  assert.match(sql, /USER_SELECTED_NODE_PAIR/);
  assert.match(sql, /automatic_batch_generation/);
});
