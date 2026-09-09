import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const readSources = async () => ({
  server: await readFile('server/local-validation-server.mjs', 'utf8'),
  page: await readFile('html/admin/local/outdoor_candidate_validation.html', 'utf8'),
  client: await readFile('js/admin/local/outdoor_candidate_validation.js', 'utf8'),
  styles: await readFile('css/admin/outdoor_candidate_validation.css', 'utf8')
});

test('Phase 4 mutation endpoints are loopback confirmation gated', async () => {
  const { server, page, client } = await readSources();
  for (const endpoint of ['osm-paths', 'generate-nodes', 'manual-node', 'generate-edges', 'connect-adjacent', 'review']) {
    assert.match(server, new RegExp(`/api/local/outdoor-candidates/${endpoint}`));
  }
  assert.match(server, /requireLocalConfirmation\(request\)/);
  assert.match(server, /x-local-validation/);
  assert.match(server, /insert into campus_flow\.map_sources/);
  assert.match(server, /insert into campus_flow\.map_source_paths/);
  assert.match(server, /overpass\.private\.coffee\/api\/interpreter/);
  assert.match(server, /overpass-api\.de\/api\/interpreter/);
  assert.match(server, /async function loadStoredOsmPaths/);
  assert.match(server, /async function findUncoveredOsmBboxes/);
  assert.match(server, /async function filterUnstoredOsmPaths/);
  assert.match(server, /UNCOVERED_AREAS_ONLY/);
  assert.match(server, /externalRequestCount: 0/);
  assert.match(server, /LOCAL_DB_OSM_CACHE/);
  assert.match(server, /startOutdoorNodeCandidateJob/);
  assert.match(server, /queryOutdoorNodeJob/);
  assert.match(server, /generateNodeCandidatesAsync/);
  assert.match(page, /generation-progress/);
  assert.match(client, /renderGenerationProgress/);
  assert.match(server, /async function createOutdoorEdgeCandidate/);
  assert.match(server, /sharedOsmSegment/);
  assert.match(server, /geometryMode === 'OSM_PATH'/);
  assert.doesNotMatch(server, /async function generateOutdoorEdgeCandidates/);
  assert.match(page, /공유 OSM 경로 구간 사용/);
  assert.match(page, /직접 연결 · Ctrl\+클릭 경유점/);
  assert.match(client, /toggleEdgeNode/);
  assert.match(client, /manualEdgeWaypoints/);
  assert.match(client, /void createSelectedEdge\(\)/);
  assert.match(server, /manualWaypointCount/);
  assert.match(server, /connectAdjacentApprovedNodes/);
  assert.match(server, /buildEdgeSegments/);
  assert.match(server, /map_source_paths stored_path/);
  assert.match(server, /requestedPathId/);
  assert.match(page, /connect-adjacent-btn/);
  assert.match(page, /수동 연속 연결/);
  assert.match(client, /connectAdjacentNodes/);
  assert.match(client, /edgeNodeIds\.splice\(0, edgeNodeIds\.length, toCandidateId\)/);
  assert.match(client, /elements\.sourceDialog\.open/);
  assert.match(client, /elements\.reviewDrawer\.classList\.contains\('open'\)/);
  assert.match(page, /review-search/);
  assert.match(page, /review-status-filter/);
  assert.match(page, /load-more-candidates/);
  assert.match(page, /workflow-step/);
  assert.match(client, /candidateDisplayLimit/);
  assert.match(client, /const maxZoom = 22/);
  assert.match(client, /const maxTileZoom = 19/);
  assert.match(client, /Math\.abs\(wheelAccumulator\) < 45/);
  assert.match(client, /candidate-hit/);
  assert.match(server, /original_payload - 'sourcePaths'/);
  assert.match(server, /limit 5000/);
  assert.match(server, /Access-Control-Allow-Origin/);
  assert.match(server, /request\.method === 'OPTIONS'/);
  assert.match(client, /window\.location\.port === '4174'/);
  assert.match(client, /http:\/\/127\.0\.0\.1:4174/);
  assert.match(page, /rel="icon" href="\/assets\/images\/favicon\.png"/);
  assert.doesNotMatch(server, /SUPABASE_URL|SUPABASE_ANON_KEY|service_role/i);
});

test('candidate review records a decision before graph promotion', async () => {
  const { server } = await readSources();
  const reviewBody = server.match(/async function reviewOutdoorCandidate[\s\S]*?\n}\n\nasync function handleApi/)?.[0] || '';
  assert.match(reviewBody, /record_candidate_decision/);
  assert.match(reviewBody, /insert into campus_flow\.routing_nodes/);
  assert.match(reviewBody, /insert into campus_flow\.routing_edges/);
  assert.ok(reviewBody.indexOf('record_candidate_decision') < reviewBody.indexOf('insert into campus_flow.routing_nodes'));
  assert.match(reviewBody, /insert into campus_flow\.audit_events/);
});

test('Admin outdoor validation is an interactive routing-graph map', async () => {
  const { server, page, client, styles } = await readSources();
  assert.match(page, /현재 개발 단계 · Phase 4/);
  assert.match(page, /경로 위 더블클릭은 노드 후보를 추가/);
  assert.match(page, /영역 선택: Shift\+드래그/);
  assert.match(page, /수동 연속 연결/);
  assert.match(page, /OpenStreetMap 위 실외 노드 및 엣지 후보/);
  assert.match(client, /tile\.openstreetmap\.org/);
  assert.match(client, /worldPixel/);
  assert.match(client, /pointerdown/);
  assert.match(client, /pointermove/);
  assert.match(client, /scheduleDragPreview/);
  assert.match(client, /translate3d/);
  assert.match(client, /completedDrag\.centerWorld/);
  assert.match(client, /clearDragPreview\(\);\s*renderMap\(\);/);
  const pointerMoveBody = client.match(/elements\.mapStage\.addEventListener\('pointermove',[\s\S]*?\n\}\);/)?.[0] || '';
  assert.doesNotMatch(pointerMoveBody, /scheduleMapRender/);
  assert.match(client, /wheel/);
  assert.match(client, /dblclick/);
  assert.match(client, /wheelAccumulator/);
  assert.match(client, /bulkApproveSelection/);
  assert.match(client, /isBulkApprovableCandidate/);
  assert.match(client, /isAlreadyApprovedEdge/);
  assert.doesNotMatch(client, /selected\.length > 200|최대 200개/);
  assert.match(client, /SHIFT-DRAG-/);
  assert.match(client, /INTERSECTIONS_ONLY/);
  assert.match(client, /manual-node/);
  assert.match(client, /loadOsmPaths/);
  assert.match(client, /APPROVED/);
  assert.match(client, /REJECTED/);
  assert.match(client, /승인되어 승격된 노드가 2개 이상 필요합니다/);
  assert.match(client, /EDGE_ALREADY_APPROVED/);
  assert.match(client, /edge-path status-/);
  assert.doesNotMatch(client, /`edge-path \$\{candidate\.status\.toLowerCase\(\)\}/);
  assert.match(styles, /\.edge-path\.status-candidate\{[^}]*stroke:/);
  assert.match(styles, /circle\.candidate\.candidate\{fill:/);
  assert.doesNotMatch(styles, /\.edge-path\.candidate\{/);
  assert.match(client, /개수 제한 없이 순차 처리/);
  assert.match(client, /이미 승인된 엣지 제외/);
  assert.match(server, /pg_advisory_xact_lock/);
  assert.match(server, /EDGE_ALREADY_APPROVED/);
});
