import {localRuntimeStatus} from './local-runtime-status.mjs';
import {makeStaticArchive} from './static-release-archive.mjs';
import {prepareMapContextResponse,acceptsGzip,matchesMapContextEtag} from './map-context-response.mjs';
import {getFloorMigrationPreview} from './floorplan-migration.mjs';
import {listOutdoorWalkableAreas,outdoorWalkableAreaCommand} from './outdoor-walkable-area-review.mjs';
import {floorReplacementCommand} from './floorplan-replacement.mjs';
import { createReadStream } from 'node:fs';
import { readFile, stat, realpath } from 'node:fs/promises';
import { makeSnapshotReader, safeMediaKey } from './campus-public-data.mjs';
import { makeLocalAdminAuth, resolveLocalAuthMode } from './local-admin-auth.mjs';
import {stageCampusSurvey,listCampusSurveyCandidates,reviewCampusSurveyCandidate,reviewCampusSurveyBatch,reviewCampusSurveyLandmark,proposeCampusSurveyCorrection,stageKnownAccessApproach,stageStationAccessApproach} from './campus-survey-stage.mjs';
import {loadCampusOutdoorSurvey,loadCampusMapContext} from './campus-outdoor-survey.mjs';
import {listSharedStructures,sharedStructureCommand} from './shared-structure-review.mjs';
import {constructionZoneCommand,listConstructionZones} from './construction-zone-review.mjs';
import {walkableAreaCommand} from './walkable-area-review.mjs';
import {reviewFacility} from './floorplan-facilities.mjs';
import { insertNormalizedNodeCandidates,stagePathOrigins,hydrateCandidateRows,sharedVerifiedSegment,buildVerifiedAdjacentSegments } from './outdoor-path-evidence.mjs';
import { listAccounts,changeAccount } from './local-admin-accounts.mjs';
import { listIndoor,indoorCommand } from './local-indoor.mjs';
import { operationsOverview,operationsCommand } from './local-operations.mjs';
import {visionProxy} from './local-vision-proxy.mjs';
import { analyzeFloorPlan,resolveFloorRedrawGap,reviewFloorRedraw,reviewRoomLabel,floorRedrawSvg } from './floorplan-reconstruction.mjs';
import { createServer } from 'node:http';
import path from 'node:path';
import { Pool } from 'pg';
import {
  PHASE4_GENERATORS,
  buildEdgeSegments,
  generateNodeCandidatesAsync,
  validateOutdoorPaths
} from './outdoor-candidate-generator.mjs';

const workspaceRoot = path.resolve(import.meta.dirname, '..');
const host = process.env.LOCAL_VALIDATION_HOST || '127.0.0.1';
const port = Number(process.env.LOCAL_VALIDATION_PORT || 4174);

if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
  throw new Error('Local validation server must bind to a loopback address.');
}

const dbHost=process.env.LOCAL_DB_HOST || '127.0.0.1';
if(!['127.0.0.1','localhost','::1'].includes(dbHost))throw new Error('Local database must bind to loopback.');
const pool = new Pool({
  host: dbHost,
  port: Number(process.env.LOCAL_DB_PORT || 55432),
  database: process.env.LOCAL_DB_NAME || 'campus_flow',
  user: process.env.LOCAL_DB_USER || 'campus_flow',
  password: process.env.LOCAL_DB_PASSWORD,
  max: 4,
  connectionTimeoutMillis: 3000,
  application_name: 'campus-flow-local-validation'
});

const publicSnapshot = makeSnapshotReader(pool,{checkRevision:true});
const snapshotListeners = new Set();
function notifySnapshotChanged(){
 publicSnapshot.invalidate();
 for(const res of snapshotListeners)if(!res.destroyed && !res.writableEnded)res.write('event: changed\ndata: {}\n\n');
}
const localAuth = makeLocalAdminAuth(pool,resolveLocalAuthMode());
const mediaRoot = path.resolve(process.env.LOCAL_MEDIA_DIRECTORY || path.join(workspaceRoot, '.local-media'));
const legacyMapPath = path.join(workspaceRoot, 'database', 'legacy', 'legacy-schema-map.json');
const integrationTestPath = path.join(workspaceRoot, 'database', 'tests', 'phase1-integration.sql');
const legacyPlan = JSON.parse(await readFile(legacyMapPath, 'utf8'));
const recentRuns = [];
const osmPathCache = new Map();
const outdoorNodeJobProgress = new Map();
let validationRunning = false;
let staticExportRunning=false;
const localReviewerId = '22000000-0000-0000-0000-000000000001';

const tableCatalog = [
  { name: 'campuses', domain: 'REFERENCE', description: '캠퍼스 경계와 표시 시간대 기준', state: 'ACTIVE' },
  { name: 'service_areas', domain: 'REFERENCE', description: '외부 길찾기를 허용하는 행정동 범위', state: 'ACTIVE' },
  { name: 'buildings', domain: 'REFERENCE', description: '캠퍼스 건물과 footprint 기준 데이터', state: 'SEEDED' },
  { name: 'floors', domain: 'INDOOR', description: '건물 층과 로컬 좌표 원점', state: 'WAITING_DATA' },
  { name: 'spaces', domain: 'INDOOR', description: '강의실·복도·로비 등 실내 공간', state: 'WAITING_DATA' },
  { name: 'floor_plans', domain: 'INDOOR', description: '층별 평면도 원본과 버전', state: 'WAITING_DATA' },
  { name: 'floor_plan_features', domain: 'INDOOR', description: '평면도에서 검출·승인된 공간 특징', state: 'WAITING_DATA' },
  { name: 'floor_alignments', domain: 'INDOOR', description: '층간 평면도 정합 변환', state: 'WAITING_DATA' },
  { name: 'spatial_scales', domain: 'INDOOR', description: '평면도 픽셀-미터 축척 버전', state: 'WAITING_DATA' },
  { name: 'map_sources', domain: 'SOURCE', description: '지도 공급자·버전·출처 메타데이터', state: 'WAITING_DATA' },
  { name: 'map_source_paths', domain: 'SOURCE', description: '수집 버전별 OSM 경로 Geometry', state: 'ACTIVE_LOCAL' },
  { name: 'routing_nodes', domain: 'ROUTING', description: '승인된 실내외 통합 경로 노드', state: 'READY' },
  { name: 'entrances', domain: 'ROUTING', description: '실내외 및 공간 출입 연결점', state: 'READY' },
  { name: 'routing_edges', domain: 'ROUTING', description: '승인된 정적 경로와 기본 비용', state: 'READY' },
  { name: 'generator_versions', domain: 'WORKFLOW', description: '자동 생성 알고리즘과 파라미터 버전', state: 'READY' },
  { name: 'processing_jobs', domain: 'WORKFLOW', description: '분석·변환 작업 실행 상태', state: 'READY' },
  { name: 'candidates', domain: 'REVIEW', description: '자동 생성 후 사람 검토가 필요한 후보', state: 'READY' },
  { name: 'candidate_decisions', domain: 'REVIEW', description: '후보 승인·수정·거절 불변 이력', state: 'APPEND_ONLY' },
  { name: 'congestion_observations', domain: 'FUTURE', description: '추후 혼잡도 공급자 연동 경계', state: 'DEFERRED' },
  { name: 'route_edge_state', domain: 'FUTURE', description: '추후 동적 경로 상태 연동 경계', state: 'DEFERRED' },
  { name: 'data_versions', domain: 'OPERATIONS', description: '배포 가능한 도메인 데이터 버전', state: 'READY' },
  { name: 'admin_principals', domain: 'SECURITY', description: '애플리케이션 관리자 권한 프로필', state: 'PROTECTED' },
  { name: 'audit_events', domain: 'SECURITY', description: '관리 작업 감사 불변 이력', state: 'APPEND_ONLY' }
];

const tableCatalogByName = new Map(tableCatalog.map((table) => [table.name, table]));
const protectedColumns = new Map([
  ['admin_principals', new Set(['auth_user_id', 'login_id'])],
  ['floor_plans', new Set(['object_key'])],
  ['processing_jobs', new Set(['input_payload', 'output_summary', 'error_message'])],
  ['audit_events', new Set(['before_state', 'after_state'])]
]);

const mimeTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.svg', 'image/svg+xml']
]);

function applySecurityHeaders(response) {
  response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  // Same-origin only. In particular, do not expose loopback data to a hostile site.
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Local-Validation');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cache-Control', 'no-store');
}

function sendJson(response, statusCode, payload) {
  applySecurityHeaders(response);
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request, maxBytes = 512 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const limitLabel = maxBytes >= 1024 * 1024
        ? `${Math.round(maxBytes / 1024 / 1024)}MB`
        : `${Math.round(maxBytes / 1024)}KB`;
      const error = new Error(`요청 본문은 ${limitLabel}를 초과할 수 없습니다.`);
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('올바른 JSON 요청이 아닙니다.');
    error.statusCode = 400;
    throw error;
  }
}

function requireLocalConfirmation(request) {
  if (request.headers['x-local-validation'] !== 'true') {
    const error = new Error('로컬 기능 점검 확인 헤더가 필요합니다.');
    error.statusCode = 403;
    throw error;
  }
}

async function ensurePhase4Generators(client) {
  const definitions = [
    {
      ...PHASE4_GENERATORS.node,
      algorithm: 'PATH_ENDPOINT_TURN_INTERSECTION',
      featureSchema: { inputs: ['WGS84_LINESTRING'], signals: ['PATH_ENDPOINT', 'DIRECTION_CHANGE', 'INTERSECTION'] },
      parameters: { turn_threshold_deg: 24, merge_distance_m: 6, promotion: 'HUMAN_APPROVAL_REQUIRED' }
    },
    {
      ...PHASE4_GENERATORS.edge,
      algorithm: 'USER_SELECTED_NODE_PAIR',
      featureSchema: { inputs: ['TWO_APPROVED_OUTDOOR_NODES'], geometry_modes: ['DIRECT', 'OSM_PATH'], output: 'WGS84_LINESTRING' },
      parameters: { automatic_batch_generation: false, preserve_osm_intermediate_points: true, promotion: 'HUMAN_APPROVAL_REQUIRED' }
    }
  ];
  for (const definition of definitions) {
    await client.query(`
      insert into campus_flow.generator_versions (
        id, generator_key, version, algorithm, feature_schema, parameters
      ) values ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
      on conflict (generator_key, version) do update
      set algorithm = excluded.algorithm,
          feature_schema = excluded.feature_schema,
          parameters = excluded.parameters
    `, [
      definition.id, definition.key, definition.version, definition.algorithm,
      JSON.stringify(definition.featureSchema), JSON.stringify(definition.parameters)
    ]);
  }
}

async function queryOutdoorCandidateDashboard() {
  const [candidateResult, countResult, jobResult] = await Promise.all([
    pool.query(`
      select c.id, c.entity_kind::text, c.status::text, c.candidate_score,
             c.feature_set,
             c.original_payload - 'sourcePaths' as original_payload,
             case when c.final_payload is null then null else c.final_payload - 'sourcePaths' end as final_payload,
             c.promoted_node_id, c.promoted_edge_id, c.created_at,
             g.generator_key, g.version as generator_version,
             case when c.original_geometry is null then null
                  else st_asgeojson(c.original_geometry)::jsonb end as original_geometry,
             case when c.final_geometry is null then null
                  else st_asgeojson(c.final_geometry)::jsonb end as final_geometry,
             d.reason as latest_reason, d.decision_timestamp
      from campus_flow.candidates c
      join campus_flow.generator_versions g on g.id = c.generator_version_id
      left join lateral (
        select reason, decision_timestamp
        from campus_flow.candidate_decisions
        where candidate_id = c.id
        order by decision_timestamp desc, id desc limit 1
      ) d on true
      where g.generator_key in ('OUTDOOR_NODE_GENERATOR', 'OUTDOOR_EDGE_GENERATOR')
        and c.status <> 'ARCHIVED'
      order by c.created_at desc
      limit 5000
    `),
    pool.query(`
      select
        count(*) filter (where g.generator_key = 'OUTDOOR_NODE_GENERATOR')::int as node_candidates,
        count(*) filter (where g.generator_key = 'OUTDOOR_EDGE_GENERATOR')::int as edge_candidates,
        count(*) filter (where c.status = 'CANDIDATE')::int as pending,
        count(*) filter (where c.status in ('APPROVED', 'MODIFIED'))::int as approved,
        count(*) filter (where c.status = 'REJECTED')::int as rejected
      from campus_flow.candidates c
      join campus_flow.generator_versions g on g.id = c.generator_version_id
      where g.generator_key in ('OUTDOOR_NODE_GENERATOR', 'OUTDOOR_EDGE_GENERATOR')
        and c.status <> 'ARCHIVED'
    `),
    pool.query(`
      select p.id, p.job_type, p.status::text, p.output_summary, p.created_at, p.completed_at
      from campus_flow.processing_jobs p
      join campus_flow.generator_versions g on g.id = p.generator_version_id
      where g.generator_key in ('OUTDOOR_NODE_GENERATOR', 'OUTDOOR_EDGE_GENERATOR')
      order by p.created_at desc limit 12
    `)
  ]);
  return {
    phase: { number: 4, key: 'OUTDOOR_CANDIDATES', state: 'ACTIVE_LOCAL_VALIDATION' },
    guardrails: {
      localOnly: true,
      remoteSupabaseMutation: false,
      humanApprovalRequired: true,
      confirmedWritesRequireDecision: true
    },
    counts: countResult.rows[0],
    candidates: candidateResult.rows,
    jobs: jobResult.rows
  };
}

function setOutdoorNodeJobProgress(jobId, update) {
  const current = outdoorNodeJobProgress.get(jobId) || { startedAt: new Date().toISOString() };
  outdoorNodeJobProgress.set(jobId, { ...current, ...update, updatedAt: new Date().toISOString() });
  if(outdoorNodeJobProgress.size>256){for(const [key,value] of outdoorNodeJobProgress){if(!['RUNNING','QUEUED'].includes(value.status)){outdoorNodeJobProgress.delete(key);if(outdoorNodeJobProgress.size<=256)break;}}}
}

const NODE_JOB_LOCK='campus-outdoor-node-generation-v1';
async function runOutdoorNodeCandidateJob(jobId,paths,options,client){
 setOutdoorNodeJobProgress(jobId,{status:'RUNNING',progress:1,stage:'STARTING',message:'교차 후보 생성 준비 중'});
 let transactionOpen=false;
 try{
  await client.query(`update campus_flow.processing_jobs set status='RUNNING',started_at=now() where id=$1`,[jobId]);
  const candidates=await generateNodeCandidatesAsync(paths,options,progress=>setOutdoorNodeJobProgress(jobId,{status:'RUNNING',...progress}));
  await client.query('begin');transactionOpen=true;
  const campus=await client.query(`select id as campus_id from campus_flow.campuses where code='DGU-SEOUL'`);if(!campus.rows[0])throw new Error('DGU-SEOUL 로컬 기준 데이터가 없습니다.');
  const written=await insertNormalizedNodeCandidates(client,{campusId:campus.rows[0].campus_id,generatorId:PHASE4_GENERATORS.node.id,jobId,rawPaths:paths,candidates,onProgress:(saved,total)=>setOutdoorNodeJobProgress(jobId,{status:'RUNNING',progress:90+Math.round(saved/Math.max(1,total)*9),stage:'SAVING',message:`후보 ${saved} / ${total} DB 저장`})});
  await client.query(`update campus_flow.processing_jobs set status='SUCCEEDED',completed_at=now(),output_summary=$2::jsonb where id=$1`,[jobId,JSON.stringify({candidateCount:candidates.length,confirmationRequired:true,progress:100,originCount:written.originCount,derivedCount:written.derivedCount})]);
  await client.query('commit');transactionOpen=false;setOutdoorNodeJobProgress(jobId,{status:'SUCCEEDED',progress:100,stage:'COMPLETED',message:`${candidates.length.toLocaleString('ko-KR')}개 후보 생성 완료`,candidateCount:candidates.length});
 }catch(error){if(transactionOpen)await client.query('rollback').catch(()=>{});await client.query(`update campus_flow.processing_jobs set status='FAILED',completed_at=now(),error_code='NODE_GENERATION_FAILED',error_message=$2 where id=$1`,[jobId,String(error.message).slice(0,1000)]).catch(()=>{});setOutdoorNodeJobProgress(jobId,{status:'FAILED',stage:'FAILED',message:error.message,error:error.message});}
 finally{await client.query(`select pg_advisory_unlock(hashtext($1))`,[NODE_JOB_LOCK]).catch(()=>{});client.release();}
}
async function startOutdoorNodeCandidateJob(body){
 const paths=validateOutdoorPaths(body.paths);if(new Set(paths.map(p=>p.id)).size!==paths.length)throw Object.assign(new Error('경로 ID는 작업 내에서 유일해야 합니다.'),{statusCode:400});
 const client=await pool.connect();let locked=false,handedOff=false,open=false;
 try{
  locked=Boolean((await client.query(`select pg_try_advisory_lock(hashtext($1)) as locked`,[NODE_JOB_LOCK])).rows[0].locked);
  if(!locked)throw Object.assign(new Error('이미 경로 교차 후보 생성 작업이 진행 중입니다.'),{statusCode:409});
  await client.query('begin');open=true;
  // Acquiring the session lock proves no live owner. Preserve interrupted jobs
  // and staged raw paths as failed evidence instead of silently duplicating them.
  await client.query(`update campus_flow.processing_jobs set status='FAILED',started_at=coalesce(started_at,created_at),completed_at=now(),error_code='INTERRUPTED_OWNER_LOST',error_message='Prior process connection was lost; staged input preserved.' where job_type='OUTDOOR_NODE_CANDIDATE_GENERATION' and status in ('QUEUED','RUNNING')`);
  await ensurePhase4Generators(client);
  const job=await client.query(`insert into campus_flow.processing_jobs(job_type,status,generator_version_id,input_version,input_payload,output_summary) values('OUTDOOR_NODE_CANDIDATE_GENERATION','QUEUED',$1,$2,$3::jsonb,'{"progress":0}'::jsonb) returning id`,[PHASE4_GENERATORS.node.id,PHASE4_GENERATORS.node.version,JSON.stringify({pathCount:paths.length,coordinateCount:paths.reduce((sum,path)=>sum+path.coordinates.length,0),options:body.options||{}})]);
  const jobId=job.rows[0].id;const campus=(await client.query("select id from campus_flow.campuses where code='DGU-SEOUL'")).rows[0];if(!campus)throw new Error('DGU-SEOUL 로컬 기준 데이터가 없습니다.');await stagePathOrigins(client,jobId,paths,campus.id);await client.query('commit');open=false;
  setOutdoorNodeJobProgress(jobId,{status:'QUEUED',progress:0,stage:'QUEUED',message:'작업 대기 중'});handedOff=true;setImmediate(()=>runOutdoorNodeCandidateJob(jobId,paths,body.options||{},client));return {jobId,state:'QUEUED',progress:0};
 }catch(e){if(open)await client.query('rollback').catch(()=>{});throw e;}
 finally{if(!handedOff){if(locked)await client.query(`select pg_advisory_unlock(hashtext($1))`,[NODE_JOB_LOCK]).catch(()=>{});client.release();}}
}

async function queryOutdoorNodeJob(jobId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)) {
    const error = new Error('올바른 작업 ID가 아닙니다.');
    error.statusCode = 400;
    throw error;
  }
  const result = await pool.query(`
    select id, status, output_summary, error_message, started_at, completed_at, created_at
    from campus_flow.processing_jobs
    where id = $1 and job_type = 'OUTDOOR_NODE_CANDIDATE_GENERATION'
  `, [jobId]);
  if (!result.rows[0]) {
    const error = new Error('후보 생성 작업을 찾을 수 없습니다.');
    error.statusCode = 404;
    throw error;
  }
  const row = result.rows[0];
  const live = outdoorNodeJobProgress.get(jobId) || {};
  const progress = Number(live.progress ?? row.output_summary?.progress ?? (row.status === 'SUCCEEDED' ? 100 : 0));
  const startedAt = live.startedAt || row.started_at || row.created_at;
  const elapsedSeconds = Math.max(0, Math.round((Date.now() - new Date(startedAt).getTime()) / 1000));
  const estimatedRemainingSeconds = progress >= 5 && progress < 100
    ? Math.max(1, Math.round(elapsedSeconds / progress * (100 - progress)))
    : null;
  return {
    jobId, status: live.status || row.status, progress,
    stage: live.stage || row.status, message: live.message || row.error_message || '작업 상태 확인 중',
    candidateCount: live.candidateCount ?? row.output_summary?.candidateCount ?? null,
    elapsedSeconds, estimatedRemainingSeconds
  };
}

const bboxEpsilon = 1e-7;

function isValidBbox(bbox) {
  return Array.isArray(bbox) && bbox.length === 4
    && bbox.every((value) => Number.isFinite(Number(value)))
    && Number(bbox[0]) < Number(bbox[2]) && Number(bbox[1]) < Number(bbox[3]);
}

function subtractBbox(base, covered) {
  const [south, west, north, east] = base;
  const intersection = [
    Math.max(south, covered[0]), Math.max(west, covered[1]),
    Math.min(north, covered[2]), Math.min(east, covered[3])
  ];
  if (intersection[0] >= intersection[2] - bboxEpsilon || intersection[1] >= intersection[3] - bboxEpsilon) {
    return [base];
  }
  const [cutSouth, cutWest, cutNorth, cutEast] = intersection;
  return [
    [south, west, cutSouth, east],
    [cutNorth, west, north, east],
    [cutSouth, west, cutNorth, cutWest],
    [cutSouth, cutEast, cutNorth, east]
  ].filter(([pieceSouth, pieceWest, pieceNorth, pieceEast]) => (
    pieceNorth - pieceSouth > bboxEpsilon && pieceEast - pieceWest > bboxEpsilon
  ));
}

function mergeAdjacentBboxes(input) {
  const bboxes = input.map((bbox) => [...bbox]);
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let first = 0; first < bboxes.length; first += 1) {
      for (let second = first + 1; second < bboxes.length; second += 1) {
        const a = bboxes[first];
        const b = bboxes[second];
        const sameLatitudeBand = Math.abs(a[0] - b[0]) < bboxEpsilon && Math.abs(a[2] - b[2]) < bboxEpsilon;
        const sameLongitudeBand = Math.abs(a[1] - b[1]) < bboxEpsilon && Math.abs(a[3] - b[3]) < bboxEpsilon;
        if (sameLatitudeBand && (Math.abs(a[3] - b[1]) < bboxEpsilon || Math.abs(b[3] - a[1]) < bboxEpsilon)) {
          bboxes[first] = [a[0], Math.min(a[1], b[1]), a[2], Math.max(a[3], b[3])];
        } else if (sameLongitudeBand && (Math.abs(a[2] - b[0]) < bboxEpsilon || Math.abs(b[2] - a[0]) < bboxEpsilon)) {
          bboxes[first] = [Math.min(a[0], b[0]), a[1], Math.max(a[2], b[2]), a[3]];
        } else {
          continue;
        }
        bboxes.splice(second, 1);
        merged = true;
        break outer;
      }
    }
  }
  return bboxes;
}

async function findUncoveredOsmBboxes(requestedBbox) {
  const sources = await pool.query(`
    select metadata
    from campus_flow.map_sources
    where provider = 'OPENSTREETMAP_OVERPASS'
      and (metadata ? 'bbox' or metadata ? 'coverageBboxes')
    order by imported_at desc
  `);
  const coveredBboxes = sources.rows.flatMap(({ metadata }) => {
    const candidates = Array.isArray(metadata?.coverageBboxes) ? metadata.coverageBboxes : [metadata?.bbox];
    return candidates.filter(isValidBbox).map((bbox) => bbox.map(Number));
  });
  let uncovered = [[...requestedBbox]];
  for (const covered of coveredBboxes) {
    uncovered = uncovered.flatMap((bbox) => subtractBbox(bbox, covered));
    if (uncovered.length === 0) break;
  }
  return { uncoveredBboxes: mergeAdjacentBboxes(uncovered), coveredBboxCount: coveredBboxes.length };
}

async function filterUnstoredOsmPaths(paths) {
  if (paths.length === 0) return [];
  const existing = await pool.query(`
    select distinct external_id
    from campus_flow.map_source_paths
    where external_id = any($1::text[])
  `, [paths.map((path) => path.id)]);
  const existingIds = new Set(existing.rows.map((row) => row.external_id));
  return paths.filter((path) => !existingIds.has(path.id));
}

async function persistOsmPathCollection(paths, requestedBbox, coverageBboxes, fetchedAt, endpoints) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const campus = await client.query(`select id from campus_flow.campuses where code = 'DGU-SEOUL'`);
    if (!campus.rows[0]) throw new Error('DGU-SEOUL 로컬 기준 데이터가 없습니다.');
    const sourceVersion = `OVERPASS-${fetchedAt}-${Math.random().toString(36).slice(2, 10)}`;
    const source = await client.query(`
      insert into campus_flow.map_sources (
        campus_id, provider, source_version, imported_at, attribution, metadata
      ) values (
        $1, 'OPENSTREETMAP_OVERPASS', $2, $3, '© OpenStreetMap contributors', $4::jsonb
      ) returning id, source_version, imported_at
    `, [
      campus.rows[0].id,
      sourceVersion,
      fetchedAt,
      JSON.stringify({
        bbox: requestedBbox,
        coverageBboxes,
        pathCount: paths.length,
        endpoints,
        collectionMode: 'UNCOVERED_AREAS_ONLY'
      })
    ]);
    const records = paths.map((path) => ({
      external_id: path.id,
      path_kind: path.tags?.highway || 'unknown',
      geometry: { type: 'LineString', coordinates: path.coordinates },
      tags: path.tags || {}
    }));
    await client.query(`
      insert into campus_flow.map_source_paths (
        map_source_id, external_id, path_kind, path_geometry, tags
      )
      select $1, record.external_id, record.path_kind,
             st_setsrid(st_geomfromgeojson(record.geometry), 4326), record.tags
      from jsonb_to_recordset($2::jsonb)
        as record(external_id text, path_kind text, geometry jsonb, tags jsonb)
    `, [source.rows[0].id, JSON.stringify(records)]);
    await client.query('commit');
    return source.rows[0];
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

async function loadStoredOsmPaths(bbox) {
  const [south, west, north, east] = bbox;
  const result = await pool.query(`
    select distinct on (path.external_id)
           path.external_id, path.tags,
           st_asgeojson(path.path_geometry)::jsonb as geometry,
           source.imported_at, source.source_version
    from campus_flow.map_source_paths path
    join campus_flow.map_sources source on source.id = path.map_source_id
    where source.provider = 'OPENSTREETMAP_OVERPASS'
      and st_intersects(
        path.path_geometry,
        st_makeenvelope($1, $2, $3, $4, 4326)
      )
    order by path.external_id, source.imported_at desc
  `, [west, south, east, north]);
  if (!result.rows.length) return null;
  const paths = result.rows.map((row) => ({
    id: row.external_id,
    coordinates: row.geometry.coordinates,
    tags: row.tags || {}
  }));
  return {
    paths,
    source: 'LOCAL_DB_OSM_CACHE',
    fetchedAt: result.rows[0].imported_at,
    bbox,
    mapSourceId: null,
    sourceVersion: result.rows[0].source_version,
    storedPathCount: paths.length,
    cached: true,
    cacheLayer: 'DATABASE'
  };
}

async function requestOverpass(query) {
  const endpoints = [
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass-api.de/api/interpreter'
  ];
  const attempts = [];
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent': 'CampusFlowLocalValidation/1.0'
        },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(35000)
      });
      if (response.ok) return { data: await response.json(), endpoint };
      attempts.push(`${new URL(endpoint).hostname}: HTTP ${response.status}`);
      if (response.status === 400) break;
    } catch (error) {
      attempts.push(`${new URL(endpoint).hostname}: ${error.name === 'TimeoutError' ? 'timeout' : 'connection error'}`);
    }
  }
  const error = new Error(`OSM 경로 서비스가 응답하지 않습니다 (${attempts.join(', ')}).`);
  error.statusCode = 502;
  throw error;
}

async function fetchOsmWalkingPaths(body) {
  const bbox = Array.isArray(body.bbox) ? body.bbox.map(Number) : [];
  if (bbox.length !== 4 || bbox.some((value) => !Number.isFinite(value))) {
    const error = new Error('현재 지도 범위가 올바르지 않습니다.');
    error.statusCode = 400;
    throw error;
  }
  const [south, west, north, east] = bbox;
  if (south < 37.4 || north > 37.75 || west < 126.8 || east > 127.2
      || south >= north || west >= east || north - south > 0.03 || east - west > 0.03) {
    const error = new Error('OSM 조회 범위는 서울 캠퍼스 주변 0.03도 이내여야 합니다.');
    error.statusCode = 400;
    throw error;
  }
  const cacheKey = bbox.map((value) => value.toFixed(5)).join(':');
  const cached = osmPathCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < 5 * 60 * 1000) return { ...cached.payload, cached: true };
  const { uncoveredBboxes, coveredBboxCount } = await findUncoveredOsmBboxes(bbox);
  if (uncoveredBboxes.length === 0) {
    const stored = await loadStoredOsmPaths(bbox);
    return stored
      ? { ...stored, coverageComplete: true, externalRequestCount: 0, coveredBboxCount }
      : {
          paths: [], source: 'LOCAL_DB_OSM_CACHE', fetchedAt: null, bbox,
          mapSourceId: null, sourceVersion: null, storedPathCount: 0,
          cached: true, cacheLayer: 'DATABASE', coverageComplete: true,
          externalRequestCount: 0, coveredBboxCount
        };
  }
  const highwayKinds = 'footway|path|pedestrian|living_street|residential|service|unclassified|tertiary|steps|cycleway';
  try {
    const responses = [];
    for (const [querySouth, queryWest, queryNorth, queryEast] of uncoveredBboxes) {
      const query = `[out:json][timeout:25];way["highway"~"^(${highwayKinds})$"]["access"!~"^(private|no)$"](${querySouth},${queryWest},${queryNorth},${queryEast});out tags geom;`;
      responses.push(await requestOverpass(query));
    }
    const fetchedPaths = responses.flatMap(({ data }) => data.elements || [])
      .filter((element) => element.type === 'way' && Array.isArray(element.geometry) && element.geometry.length >= 2)
      .map((element) => ({
        id: `OSM-WAY-${element.id}`,
        coordinates: element.geometry.map((point) => [Number(point.lon), Number(point.lat)]),
        tags: { highway: element.tags?.highway || null, name: element.tags?.name || element.tags?.['name:ko'] || null }
      }));
    const uniqueFetchedPaths = [...new Map(fetchedPaths.map((path) => [path.id, path])).values()];
    const newPaths = await filterUnstoredOsmPaths(uniqueFetchedPaths);
    const fetchedAt = new Date().toISOString();
    const endpoints = [...new Set(responses.map(({ endpoint }) => new URL(endpoint).hostname))];
    const collection = await persistOsmPathCollection(newPaths, bbox, uncoveredBboxes, fetchedAt, endpoints);
    const stored = await loadStoredOsmPaths(bbox);
    const paths = stored?.paths || newPaths;
    const payload = {
      paths,
      source: 'OPENSTREETMAP_OVERPASS',
      endpoint: endpoints.join(', '),
      fetchedAt,
      bbox,
      mapSourceId: collection.id,
      sourceVersion: collection.source_version,
      storedPathCount: paths.length,
      newStoredPathCount: newPaths.length,
      queriedBboxes: uncoveredBboxes,
      externalRequestCount: uncoveredBboxes.length,
      coveredBboxCount,
      coverageComplete: true
    };
    osmPathCache.set(cacheKey, { cachedAt: Date.now(), payload });
    while(osmPathCache.size>32)osmPathCache.delete(osmPathCache.keys().next().value);
    return { ...payload, cached: false };
  } catch (upstreamError) {
    const stored = await loadStoredOsmPaths(bbox);
    if (stored) return stored;
    throw upstreamError;
  }
}

async function createManualOutdoorNodeCandidate(body) {
  const coordinate = Array.isArray(body.coordinate) ? body.coordinate.map(Number) : [];
  const sourcePath = body.sourcePath || null;
  const pathRef = body.pathRef || null;
  try {
    validateOutdoorPaths([{ id: 'MANUAL-MAP-POINT', coordinates: [coordinate, coordinate] }]);
    if (!sourcePath || !pathRef || String(sourcePath.id) !== String(pathRef.pathId)) throw new Error('보행 경로 연결 정보가 필요합니다.');
    validateOutdoorPaths([sourcePath]);
    const sourceIndex = Number(pathRef.sourceIndex);
    if (!Number.isInteger(sourceIndex) || sourceIndex < 0 || sourceIndex >= sourcePath.coordinates.length
        || Math.abs(Number(sourcePath.coordinates[sourceIndex][0]) - coordinate[0]) > 1e-7
        || Math.abs(Number(sourcePath.coordinates[sourceIndex][1]) - coordinate[1]) > 1e-7) {
      throw new Error('노드 좌표가 보행 경로 위에 있지 않습니다.');
    }
  } catch (error) {
    error.statusCode = 400;
    throw error;
  }
  const client = await pool.connect();
  try {
    await client.query('begin');
    await ensurePhase4Generators(client);
    const campus = await client.query(`select id from campus_flow.campuses where code = 'DGU-SEOUL'`);
    if (!campus.rows[0]) throw new Error('DGU-SEOUL 로컬 기준 데이터가 없습니다.');
    const duplicate = await client.query(`
      select id from campus_flow.candidates
      where entity_kind = 'NODE' and status = 'CANDIDATE'
        and case when st_srid(original_geometry)=4326 then st_dwithin(original_geometry::geography, st_setsrid(st_makepoint($1, $2), 4326)::geography, 1.5) else false end
      limit 1
    `, coordinate);
    if (duplicate.rows[0]) {
      const error = new Error('1.5m 이내에 이미 검토 대기 중인 노드 후보가 있습니다.');
      error.statusCode = 409;
      throw error;
    }
    const job = await client.query(`
      insert into campus_flow.processing_jobs (
        job_type, status, generator_version_id, input_version, input_payload,
        started_at, completed_at, output_summary
      ) values (
        'OUTDOOR_MANUAL_NODE_CANDIDATE', 'SUCCEEDED', $1, $2, $3::jsonb,
        now(), now(), '{"candidateCount":1,"confirmationRequired":true}'::jsonb
      ) returning id
    `, [PHASE4_GENERATORS.node.id, PHASE4_GENERATORS.node.version, JSON.stringify({ coordinate, source: 'ADMIN_MAP_DOUBLE_CLICK' })]);
    const normalizedSource=validateOutdoorPaths([sourcePath])[0];
    const inserted=await insertNormalizedNodeCandidates(client,{campusId:campus.rows[0].id,generatorId:PHASE4_GENERATORS.node.id,jobId:job.rows[0].id,rawPaths:[normalizedSource],candidates:[{
      key:'MANUAL-NODE',coordinate,score:1,featureSet:{scope:'OUTDOOR',signals:['MANUAL_MAP_DOUBLE_CLICK'],source_path_count:1},payload:{scope:'OUTDOOR',kind:'WAYPOINT',coordinate,pathRefs:[{pathId:normalizedSource.id,sourceIndex:Number(pathRef.sourceIndex)}],sourcePaths:[normalizedSource],source:'ADMIN_MAP_DOUBLE_CLICK'}
    }]});
    await client.query('commit');
    return { jobId: job.rows[0].id, candidateId: inserted.candidateIds[0], state: 'REVIEW_REQUIRED' };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

function candidatePayload(row) {
  return row.final_payload || row.original_payload || {};
}

function sharedOsmSegment(fromCandidate,toCandidate,preferredPathId=null,preferredHash=null){return sharedVerifiedSegment(fromCandidate,toCandidate,preferredPathId,preferredHash);}

async function createOutdoorEdgeCandidate(body) {
  const fromCandidateId = String(body.fromCandidateId || '');
  const toCandidateId = String(body.toCandidateId || '');
  const geometryMode = String(body.geometryMode || 'DIRECT').toUpperCase();
  const requestedPathId = body.pathId ? String(body.pathId) : null;
  if (![fromCandidateId, toCandidateId].every((id) => /^[0-9a-f-]{36}$/i.test(id)) || fromCandidateId === toCandidateId) {
    const error = new Error('서로 다른 승인 노드 후보 2개가 필요합니다.');
    error.statusCode = 400;
    throw error;
  }
  if (!['DIRECT', 'OSM_PATH'].includes(geometryMode)) {
    const error = new Error('엣지 연결 방식은 DIRECT 또는 OSM_PATH만 허용됩니다.');
    error.statusCode = 400;
    throw error;
  }
  const manualWaypoints = Array.isArray(body.waypoints) ? body.waypoints : [];
  if (manualWaypoints.length > 100) {
    const error = new Error('수동 경유점은 엣지 하나당 최대 100개까지 허용됩니다.');
    error.statusCode = 400;
    throw error;
  }
  const client = await pool.connect();
  try {
    await client.query('begin');
    await ensurePhase4Generators(client);
    const approvedNodes = await client.query(`
      select c.id, c.campus_id, c.promoted_node_id, c.original_payload, c.final_payload,
             st_asgeojson(coalesce(c.final_geometry, c.original_geometry))::jsonb as geometry
      from campus_flow.candidates c
      join campus_flow.generator_versions g on g.id = c.generator_version_id
      where g.generator_key = 'OUTDOOR_NODE_GENERATOR'
        and c.status in ('APPROVED', 'MODIFIED')
        and c.promoted_node_id is not null
        and c.id = any($1::uuid[])
      for update
    `, [[fromCandidateId, toCandidateId]]);
    if (approvedNodes.rowCount !== 2) {
      const error = new Error('선택한 두 노드가 모두 승인·승격된 상태여야 합니다.');
      error.statusCode = 409;
      throw error;
    }
    const hydrated=await hydrateCandidateRows(client,approvedNodes.rows);
    const byId = new Map(hydrated.map((row) => [row.id, row]));
    const fromCandidate = byId.get(fromCandidateId);
    const toCandidate = byId.get(toCandidateId);
    let pathId = null;let derivedHash=null;
    let coordinates;
    if (geometryMode === 'OSM_PATH') {
      const segment = sharedOsmSegment(fromCandidate, toCandidate, requestedPathId, body.derivedHash||null);
      if (!segment) {
        const error = new Error('두 노드가 공유하는 OSM 원본 경로 구간이 없습니다. 직선 직접 연결을 사용하십시오.');
        error.statusCode = 409;
        throw error;
      }
      ({ pathId, derivedHash, coordinates } = segment);
    } else {
      coordinates = [fromCandidate.geometry.coordinates, ...manualWaypoints, toCandidate.geometry.coordinates];
      try {
        coordinates = validateOutdoorPaths([{ id: 'MANUAL-EDGE-PATH', coordinates }])[0].coordinates;
      } catch (error) {
        error.statusCode = 400;
        throw error;
      }
    }
    const sourceKey = `${[fromCandidateId, toCandidateId].sort().join(':')}:${geometryMode}:${pathId || 'DIRECT'}:${derivedHash||''}`;
    const duplicate = await client.query(`
      select 1 from campus_flow.candidates
      where generator_version_id = $1 and original_payload->>'sourceKey' = $2
        and status <> 'ARCHIVED' limit 1
    `, [PHASE4_GENERATORS.edge.id, sourceKey]);
    if (duplicate.rowCount) {
      const error = new Error('같은 두 노드와 연결 방식의 활성 엣지 후보가 이미 존재합니다.');
      error.statusCode = 409;
      throw error;
    }
    const geoJson = JSON.stringify({ type: 'LineString', coordinates });
    const distance = await client.query(`select st_length(st_setsrid(st_geomfromgeojson($1), 4326)::geography) as metres`, [geoJson]);
    const distanceM = Number(distance.rows[0].metres);
    const job = await client.query(`
      insert into campus_flow.processing_jobs (
        job_type, status, generator_version_id, input_version, input_payload,
        started_at, completed_at, output_summary
      ) values (
        'OUTDOOR_EDGE_CANDIDATE_GENERATION', 'SUCCEEDED', $1, $2, $3::jsonb,
        now(), now(), $4::jsonb
      ) returning id
    `, [
      PHASE4_GENERATORS.edge.id, PHASE4_GENERATORS.edge.version,
      JSON.stringify({ fromCandidateId, toCandidateId, geometryMode, pathId }),
      JSON.stringify({ segmentCount: 1, confirmationRequired: true })
    ]);
    const inserted = await client.query(`
      insert into campus_flow.candidates (
        campus_id, entity_kind, generator_version_id, processing_job_id,
        candidate_score, feature_set, original_geometry, original_payload
      ) values (
        $1, 'EDGE', $2, $3, $4, $5::jsonb,
        st_setsrid(st_geomfromgeojson($6), 4326), $7::jsonb
      ) returning id
    `, [
      fromCandidate.campus_id, PHASE4_GENERATORS.edge.id, job.rows[0].id,
      geometryMode === 'OSM_PATH' ? 0.96 : 1,
      JSON.stringify({
        scope: 'OUTDOOR',
        signals: geometryMode === 'OSM_PATH'
          ? ['USER_SELECTED_NODE_PAIR', 'OSM_SOURCE_PATH']
          : ['USER_SELECTED_NODE_PAIR', manualWaypoints.length ? 'MANUAL_WAYPOINT_PATH' : 'DIRECT_CONNECTION'],
        point_count: coordinates.length
      }),
      geoJson,
      JSON.stringify({
        scope: 'OUTDOOR', kind: 'WALK', direction: 'BIDIRECTIONAL', sourceKey,
        geometryMode, pathId, derivedHash, manualWaypointCount: manualWaypoints.length, fromCandidateId, toCandidateId,
        fromNodeId: fromCandidate.promoted_node_id, toNodeId: toCandidate.promoted_node_id,
        coordinates, distanceM: Number(distanceM.toFixed(3))
      })
    ]);
    await client.query('commit');
    return { jobId: job.rows[0].id, candidateId: inserted.rows[0].id, candidateCount: 1, geometryMode, state: 'REVIEW_REQUIRED' };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

async function connectAdjacentApprovedNodes() {
  const approvedNodes = await pool.query(`
    select c.id, c.promoted_node_id, c.original_payload, c.final_payload
    from campus_flow.candidates c
    join campus_flow.generator_versions g on g.id = c.generator_version_id
    where g.generator_key = 'OUTDOOR_NODE_GENERATOR'
      and c.status in ('APPROVED', 'MODIFIED')
      and c.promoted_node_id is not null
      and exists (
        select 1
        from jsonb_array_elements(coalesce(c.final_payload, c.original_payload)->'pathRefs') ref
        join campus_flow.map_source_paths stored_path
          on stored_path.external_id = ref->>'pathId'
      )
  `);
  const hydrated=await hydrateCandidateRows(pool,approvedNodes.rows);
  const segments = buildVerifiedAdjacentSegments(hydrated,{officialOnly:true});
  const uniqueSegments = [...new Map(segments.map((segment) => [
    `${segment.pathId}:${segment.derivedHash}:${[segment.fromCandidateId, segment.toCandidateId].sort().join(':')}`,
    segment
  ])).values()];
  let createdCount = 0;
  let skippedCount = 0;
  const failures = [];
  for (const segment of uniqueSegments) {
    try {
      await createOutdoorEdgeCandidate({
        fromCandidateId: segment.fromCandidateId,
        toCandidateId: segment.toCandidateId,
        geometryMode: 'OSM_PATH',
        pathId: segment.pathId,derivedHash:segment.derivedHash
      });
      createdCount += 1;
    } catch (error) {
      if (error.statusCode === 409 && /이미 존재/.test(error.message)) skippedCount += 1;
      else failures.push({
        pathId: segment.pathId,
        fromCandidateId: segment.fromCandidateId,
        toCandidateId: segment.toCandidateId,
        error: error.message
      });
    }
  }
  return {
    state: failures.length ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED',
    eligibleNodeCount: approvedNodes.rowCount,
    adjacentPairCount: uniqueSegments.length,
    createdCount,
    skippedCount,
    failedCount: failures.length,
    failures: failures.slice(0, 20)
  };
}

async function reviewOutdoorCandidate(body, reviewerId = localReviewerId,authenticated=false) {
  const candidateId = String(body.candidateId || '');
  const decision = String(body.decision || '').toUpperCase();
  if (!/^[0-9a-f-]{36}$/i.test(candidateId)) {
    const error = new Error('올바른 후보 ID가 필요합니다.');
    error.statusCode = 400;
    throw error;
  }
  if (!['APPROVED', 'REJECTED', 'MODIFIED'].includes(decision)) {
    const error = new Error('APPROVED, REJECTED, MODIFIED 결정만 허용됩니다.');
    error.statusCode = 400;
    throw error;
  }
  const client = await pool.connect();
  try {
    await client.query('begin');
    if(authenticated){const actor=await client.query(`select id from campus_flow.admin_principals where id=$1 and is_active and role in ('APPROVER','SUPER_ADMIN') for share`,[reviewerId]);if(!actor.rowCount)throw Object.assign(new Error('현재 검토 권한 필요'),{statusCode:403});}
    const selected = await client.query(`
      select c.*, g.generator_key
      from campus_flow.candidates c
      join campus_flow.generator_versions g on g.id = c.generator_version_id
      where c.id = $1 and g.generator_key in ('OUTDOOR_NODE_GENERATOR', 'OUTDOOR_EDGE_GENERATOR')
      for update
    `, [candidateId]);
    const candidate = selected.rows[0];
    if (!candidate) {
      const error = new Error('실외 후보를 찾을 수 없습니다.');
      error.statusCode = 404;
      throw error;
    }
    if (candidate.status !== 'CANDIDATE') {
      const error = new Error('이미 검토가 완료된 후보입니다.');
      error.statusCode = 409;
      throw error;
    }

    if (candidate.entity_kind === 'EDGE' && ['APPROVED', 'MODIFIED'].includes(decision)) {
      const approvalPayload = candidate.final_payload || candidate.original_payload || {};
      const sourceKey = approvalPayload.sourceKey ? String(approvalPayload.sourceKey) : null;
      if (sourceKey) await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [sourceKey]);
      const alreadyApproved = await client.query(`
        select 1
        where ($2::text is not null and exists (
          select 1 from campus_flow.candidates approved
          where approved.id <> $1
            and approved.entity_kind = 'EDGE'
            and approved.status in ('APPROVED', 'MODIFIED')
            and approved.promoted_edge_id is not null
            and coalesce(approved.final_payload, approved.original_payload)->>'sourceKey' = $2
        )) or exists (
          select 1 from campus_flow.routing_edges edge
          where edge.campus_id = $3
            and edge.is_active
            and ((edge.from_node_id = $4 and edge.to_node_id = $5)
              or (edge.from_node_id = $5 and edge.to_node_id = $4))
            and st_equals(edge.path_geometry, coalesce($6::geometry, $7::geometry))
        )
        limit 1
      `, [
        candidate.id, sourceKey, candidate.campus_id,
        approvalPayload.fromNodeId, approvalPayload.toNodeId,
        candidate.final_geometry, candidate.original_geometry
      ]);
      if (alreadyApproved.rowCount) {
        const error = new Error('동일한 엣지가 이미 승인되어 승인 대상에서 제외되었습니다.');
        error.statusCode = 409;
        error.code = 'EDGE_ALREADY_APPROVED';
        throw error;
      }
    }

    let finalGeometry = null;
    let finalPayload = null;
    if (decision === 'MODIFIED') {
      if (candidate.entity_kind === 'NODE') {
        const coordinate = body.coordinate?.map(Number);
        validateOutdoorPaths([{ id: 'MODIFIED', coordinates: [coordinate, coordinate] }]);
        finalGeometry = JSON.stringify({ type: 'Point', coordinates: coordinate });
        finalPayload = { ...candidate.original_payload, coordinate, modified: true };
      } else {
        const coordinates = body.coordinates;
        validateOutdoorPaths([{ id: 'MODIFIED', coordinates }]);
        finalGeometry = JSON.stringify({ type: 'LineString', coordinates });
        finalPayload = { ...candidate.original_payload, coordinates, modified: true };
      }
    }

    await client.query(`
      select campus_flow.record_candidate_decision(
        $1, $2::campus_flow.candidate_status, $3,
        case when $4::jsonb is null then null else st_setsrid(st_geomfromgeojson($4::jsonb), 4326) end,
        $5::jsonb, $6
      )
    `, [
      candidateId, decision, reviewerId, finalGeometry,
      finalPayload ? JSON.stringify(finalPayload) : null,
      String(body.reason || '로컬 Phase 4 기능 점검').slice(0, 500)
    ]);

    let promotedId = null;
    if (['APPROVED', 'MODIFIED'].includes(decision)) {
      const payload = finalPayload || candidate.original_payload;
      if (candidate.entity_kind === 'NODE') {
        const serviceArea = await client.query(`
          select id from campus_flow.service_areas
          where campus_id = $1 and is_active order by code limit 1
        `, [candidate.campus_id]);
        const inserted = await client.query(`
          insert into campus_flow.routing_nodes (
            campus_id, service_area_id, code, name, scope, kind, coordinate_space,
            position, source_position, source_kind, source_version,
            approved_at, approved_by
          ) values (
            $1, $2, $3, $4, 'OUTDOOR', $5::campus_flow.node_kind, 'WGS84',
            (select coalesce(final_geometry, original_geometry)
               from campus_flow.candidates where id = $6),
            $7::jsonb, 'MAP', $8, now(), $9
          ) returning id
        `, [
          candidate.campus_id, serviceArea.rows[0]?.id,
          `OUT-P4-${candidate.id.slice(0, 8)}`,
          `Phase 4 ${payload.kind || 'WAYPOINT'} 후보`, payload.kind || 'WAYPOINT',
          candidateId, JSON.stringify(payload), PHASE4_GENERATORS.node.version, reviewerId
        ]);
        promotedId = inserted.rows[0].id;
        await client.query(`update campus_flow.candidates set promoted_node_id = $2 where id = $1`, [candidateId, promotedId]);
      } else {
        const fromNode = payload.fromNodeId;
        const toNode = payload.toNodeId;
        const coordinates = payload.coordinates;
        const geoJson = JSON.stringify({ type: 'LineString', coordinates });
        const distanceResult = await client.query(`
          select st_length(st_setsrid(st_geomfromgeojson($1), 4326)::geography) as distance_m
        `, [geoJson]);
        const distanceM = Number(distanceResult.rows[0].distance_m);
        const inserted = await client.query(`
          insert into campus_flow.routing_edges (
            campus_id, from_node_id, to_node_id, scope, kind, direction,
            coordinate_space, path_geometry, source_path, distance_m, base_cost,
            source_kind, source_version, approved_at, approved_by
          ) values (
            $1, $2, $3, 'OUTDOOR', 'WALK', 'BIDIRECTIONAL', 'WGS84',
            st_setsrid(st_geomfromgeojson($4), 4326), $5::jsonb, $6, $6,
            'MAP', $7, now(), $8
          ) returning id
        `, [
          candidate.campus_id, fromNode, toNode, geoJson,
          JSON.stringify(coordinates), distanceM, PHASE4_GENERATORS.edge.version, reviewerId
        ]);
        promotedId = inserted.rows[0].id;
        await client.query(`update campus_flow.candidates set promoted_edge_id = $2 where id = $1`, [candidateId, promotedId]);
      }
    }
    await client.query(`
      insert into campus_flow.audit_events (
        actor_id, action, target_type, target_id, risk_level, approval_required, after_state, reason
      ) values ((select id from campus_flow.admin_principals where id=$4), 'PHASE4_CANDIDATE_REVIEW', 'candidate', $1, 'HIGH', true, $2::jsonb, $3)
    `, [candidateId, JSON.stringify({ decision, promotedId }), String(body.reason || '로컬 Phase 4 기능 점검').slice(0, 500), reviewerId]);
    await client.query('commit');
    return { candidateId, decision, promotedId };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function sanitizeValue(value) {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (!value || typeof value !== 'object') return value;
  const sensitiveKey = /(api.?key|access.?token|refresh.?token|password|secret|credential|session.?id)/i;
  return Object.fromEntries(Object.entries(value).map(([key, nestedValue]) => [
    key,
    sensitiveKey.test(key) ? '[보호된 값]' : sanitizeValue(nestedValue)
  ]));
}

function sanitizeTableRows(tableName, rows) {
  const protectedSet = protectedColumns.get(tableName) || new Set();
  return rows.map(({ record }) => Object.fromEntries(
    Object.entries(record).map(([key, value]) => [
      key,
      protectedSet.has(key) && value !== null ? '[보호된 필드]' : sanitizeValue(value)
    ])
  ));
}

async function queryTableDetail(tableName, requestedLimit, requestedOffset) {
  const catalogEntry = tableCatalogByName.get(tableName);
  if (!catalogEntry) {
    const error = new Error('Unknown or restricted table.');
    error.statusCode = 404;
    throw error;
  }

  const limit = Math.min(Math.max(Number(requestedLimit) || 50, 1), 100);
  const offset = Math.max(Number(requestedOffset) || 0, 0);
  const columnsResult = await pool.query(`
    select column_name, data_type, udt_name, is_nullable, column_default,
           ordinal_position
    from information_schema.columns
    where table_schema = 'campus_flow' and table_name = $1
    order by ordinal_position
  `, [tableName]);

  const tableIdentifier = quoteIdentifier(tableName);
  const geometryColumns = columnsResult.rows.filter((column) => column.udt_name === 'geometry');
  const geometryOverlay = geometryColumns.length
    ? ` || jsonb_build_object(${geometryColumns.map((column) => {
        const identifier = quoteIdentifier(column.column_name);
        return `'${column.column_name}', case when t.${identifier} is null then null else st_asgeojson(t.${identifier})::jsonb end`;
      }).join(', ')})`
    : '';
  const createdAtColumn = columnsResult.rows.find((column) => column.column_name === 'created_at');
  const idColumn = columnsResult.rows.find((column) => column.column_name === 'id');
  const codeColumn = columnsResult.rows.find((column) => column.column_name === 'code');
  const orderClause = codeColumn
    ? `order by t.code${idColumn ? ', t.id' : ''}`
    : createdAtColumn
      ? `order by t.created_at desc${idColumn ? ', t.id' : ''}`
    : idColumn ? 'order by t.id' : '';

  const [countResult, rowsResult] = await Promise.all([
    pool.query(`select count(*)::int as count from campus_flow.${tableIdentifier}`),
    pool.query(`
      select to_jsonb(t)${geometryOverlay} as record
      from campus_flow.${tableIdentifier} t
      ${orderClause}
      limit $1 offset $2
    `, [limit, offset])
  ]);

  const protectedSet = protectedColumns.get(tableName) || new Set();
  return {
    table: catalogEntry,
    columns: columnsResult.rows.map((column) => ({
      ...column,
      protected: protectedSet.has(column.column_name),
      geometry: column.udt_name === 'geometry'
    })),
    pagination: { total: countResult.rows[0].count, limit, offset },
    rows: sanitizeTableRows(tableName, rowsResult.rows)
  };
}

async function queryOverview() {
  const [system, inventory, tableStats, candidateStates, jobs, campuses] = await Promise.all([
    pool.query(`
      select current_database() as database_name,
             current_user as database_user,
             current_setting('server_version') as postgres_version,
             postgis_lib_version() as postgis_version,
             current_setting('TimeZone') as storage_timezone,
             now() as checked_at
    `),
    pool.query(`
      select
        count(*) filter (where table_type = 'BASE TABLE')::int as table_count,
        (select count(*)::int from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'campus_flow' and t.typtype = 'e') as enum_count,
        (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'campus_flow') as function_count,
        (select count(*)::int from information_schema.triggers where trigger_schema = 'campus_flow') as trigger_count
      from information_schema.tables
      where table_schema = 'campus_flow'
    `),
    pool.query(`
      select relname as table_name, n_live_tup::bigint as estimated_rows
      from pg_stat_user_tables
      where schemaname = 'campus_flow'
      order by relname
    `),
    pool.query(`
      select status::text, count(*)::int as count
      from campus_flow.candidates
      group by status
      order by status
    `),
    pool.query(`
      select id, job_type, status::text, created_at, completed_at, error_code
      from campus_flow.processing_jobs
      order by created_at desc
      limit 8
    `),
    pool.query(`
      select c.id, c.code, c.name, c.timezone,
             count(distinct b.id)::int as building_count,
             coalesce(
               jsonb_agg(distinct jsonb_build_object(
                 'code', a.code,
                 'name', a.name,
                 'boundaryStatus', coalesce(a.source_ref->>'boundary_status', 'READY')
               )) filter (where a.id is not null),
               '[]'::jsonb
             ) as service_areas
      from campus_flow.campuses c
      left join campus_flow.buildings b on b.campus_id = c.id
      left join campus_flow.service_areas a on a.campus_id = c.id and a.is_active
      group by c.id
      order by c.code
    `)
  ]);

  const rowMap = Object.fromEntries(tableStats.rows.map((row) => [row.table_name, Number(row.estimated_rows)]));
  const counts = {
    campuses: rowMap.campuses || 0,
    buildings: rowMap.buildings || 0,
    floors: rowMap.floors || 0,
    confirmedNodes: rowMap.routing_nodes || 0,
    confirmedEdges: rowMap.routing_edges || 0,
    candidates: rowMap.candidates || 0,
    dynamicStates: rowMap.route_edge_state || 0,
    auditEvents: rowMap.audit_events || 0
  };

  return {
    connection: { state: 'READY', ...system.rows[0] },
    inventory: inventory.rows[0],
    counts,
    candidateStates: candidateStates.rows,
    jobs: jobs.rows,
    campuses: campuses.rows,
    tableStats: tableStats.rows
  };
}

async function runIntegrationValidation() {
  if (validationRunning) {
    const error = new Error('A validation run is already in progress.');
    error.statusCode = 409;
    throw error;
  }

  validationRunning = true;
  const startedAt = new Date();
  const started = performance.now();
  try {
    const rawSql = await readFile(integrationTestPath, 'utf8');
    const executableSql = rawSql.replace(/^\\set[^\n]*\n/gm, '');
    await pool.query(executableSql);
    const run = {
      id: crypto.randomUUID(),
      status: 'PASSED',
      startedAt: startedAt.toISOString(),
      durationMs: Math.round(performance.now() - started),
      checks: 11
    };
    recentRuns.unshift(run);
    recentRuns.splice(10);
    return run;
  } catch (error) {
    const run = {
      id: crypto.randomUUID(),
      status: 'FAILED',
      startedAt: startedAt.toISOString(),
      durationMs: Math.round(performance.now() - started),
      checks: 11,
      error: error.message
    };
    recentRuns.unshift(run);
    recentRuns.splice(10);
    throw error;
  } finally {
    validationRunning = false;
  }
}

async function handleApi(request, response, pathname) {
  if(pathname.startsWith('/api/local/vision/')){
    if(!request.localReviewerId){sendJson(response,403,{error:'실제 로컬 관리자 인증 필요'});return true;}
    try{
      let body;
      if(request.method==='POST'){requireLocalConfirmation(request);body=await readJsonBody(request,4096);}
      const result=await visionProxy(request.method,pathname,body);
      if(result.kind==='jpeg'){applySecurityHeaders(response);response.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':result.data.length});response.end(result.data);}
      else sendJson(response,200,result.data);
    }catch(error){sendJson(response,error.statusCode||503,{error:error.statusCode?error.message:'공간분석 서비스 미연결'});}
    return true;
  }

  if(pathname==='/api/local/static-export'&&request.method==='GET'){
    if(!request.localReviewerId){sendJson(response,403,{error:'실제 관리자 인증 필요'});return true;}
    try{requireLocalConfirmation(request);}catch(e){sendJson(response,e.statusCode,{error:e.message});return true;}
    if(staticExportRunning){sendJson(response,409,{error:'정적 지도 생성 중입니다.'});return true;}
    staticExportRunning=true;
    try{const {bytes,release}=await makeStaticArchive(pool);applySecurityHeaders(response);response.writeHead(200,{'Content-Type':'application/zip','Content-Length':bytes.length,'Content-Disposition':`attachment; filename="campus-static-${release.revision.slice(0,12)}.zip"`,'X-Campus-Release':release.revision});response.end(bytes);}
    catch(e){sendJson(response,500,{error:'정적 지도 내보내기 실패'});}finally{staticExportRunning=false;}return true;
  }

  if(request.method==='GET'&&pathname==='/api/local/indoor/preview'){
    try{const records=(await pool.query(`select r.id,r.version,r.status,r.width,r.height,r.is_active,p.version plan_version,b.id building_id,b.name building_name,f.id floor_id,f.label floor_label from campus_geo.floor_reconstructions r join campus_flow.floor_plans p on p.id=r.source_plan_id join campus_flow.floors f on f.id=p.floor_id join campus_flow.buildings b on b.id=f.building_id where b.campus_id='10000000-0000-0000-0000-000000000001' order by b.name,f.floor_number,f.floor_key,r.is_active desc,p.version desc,r.version desc limit 2000`)).rows;sendJson(response,200,{records});}catch(e){sendJson(response,500,{error:'재도면 목록 조회 실패'});}return true;
  }
  if(request.method==='GET'&&pathname.startsWith('/api/local/indoor/preview/')){
    try{const id=pathname.slice('/api/local/indoor/preview/'.length);if(!/^[0-9a-f-]{36}$/i.test(id))throw Object.assign(new Error('Not found'),{statusCode:404});
      const info=(await pool.query(`select r.quality,(select count(*)::int from campus_geo.reconstruction_nodes n where n.reconstruction_id=r.id) node_count,(select count(*)::int from campus_geo.reconstruction_edges e where e.reconstruction_id=r.id) edge_count from campus_geo.floor_reconstructions r join campus_flow.floor_plans p on p.id=r.source_plan_id join campus_flow.floors f on f.id=p.floor_id join campus_flow.buildings b on b.id=f.building_id where r.id=$1 and b.campus_id='10000000-0000-0000-0000-000000000001'`,[id])).rows[0];if(!info)throw Object.assign(new Error('Not found'),{statusCode:404});
      const rooms=(await pool.query(`select f.ordinal,f.candidate_label,rv.label reviewed_label from campus_geo.floor_vector_features f left join campus_geo.current_room_reviews rv on rv.reconstruction_id=f.reconstruction_id and rv.feature_ordinal=f.ordinal where f.reconstruction_id=$1 and f.kind='ROOM_BOUNDARY' and (f.candidate_label is not null or rv.label is not null) order by coalesce(rv.label,f.candidate_label),f.ordinal`,[id])).rows;
      // Review UI only needs short quality reason codes/messages, not the entire analysis payload.
      const quality={resubmitReasons:(info.quality?.resubmitReasons||[]).map(v=>typeof v==='string'?v:{code:v.code,message:v.message})};sendJson(response,200,{quality,node_count:info.node_count,edge_count:info.edge_count,rooms});
    }catch(e){sendJson(response,e.statusCode||500,{error:'재도면 검토 자료 조회 실패'});}return true;
  }

  if(request.method==='GET'&&pathname.startsWith('/api/local/indoor/replacement-preview/')){try{sendJson(response,200,await getFloorMigrationPreview(pool,pathname.slice('/api/local/indoor/replacement-preview/'.length)));}catch(e){sendJson(response,e.statusCode||500,{error:e.statusCode?e.message:'교체 대응표 조회 실패'});}return true;}
  if(request.method==='GET' && pathname.startsWith('/api/local/indoor/source-image/')) {
    try{const id=pathname.slice('/api/local/indoor/source-image/'.length);if(!/^[0-9a-f-]{36}$/i.test(id))throw Object.assign(new Error('Not found'),{statusCode:404});
      const f=(await pool.query(`select object_key,media_type from campus_flow.floor_plans where id=$1`,[id])).rows[0];if(!f||!safeMediaKey(f.object_key))throw Object.assign(new Error('Not found'),{statusCode:404});const root=await realpath(mediaRoot),actual=await realpath(path.join(root,f.object_key));if(!actual.startsWith(root+path.sep))throw Object.assign(new Error('Not found'),{statusCode:404});const info=await stat(actual);if(!info.isFile())throw Object.assign(new Error('Not found'),{statusCode:404});applySecurityHeaders(response);response.writeHead(200,{'Content-Type':f.media_type,'Content-Length':info.size});createReadStream(actual).pipe(response);}
    catch(error){sendJson(response,error.statusCode||404,{error:'로컬 원본 평면도 조회 실패'});}return true;
  }
  if(request.method==='GET' && pathname.startsWith('/api/local/indoor/redraw/')){
    try{const svg=await floorRedrawSvg(pool,pathname.slice('/api/local/indoor/redraw/'.length),{publicOnly:false,presentationMode:new URL(request.url,'http://localhost').searchParams.get('view')==='structure'?'structure':'graph'});applySecurityHeaders(response);response.writeHead(200,{'Content-Type':'image/svg+xml; charset=utf-8'});response.end(svg);}catch(error){sendJson(response,error.statusCode||404,{error:'재도면 조회 실패'});}return true;
  }

  if(pathname==='/api/local/operations'){
    if(!request.localReviewerId){sendJson(response,403,{error:'운영 데이터 관리는 실제 로컬 관리자 인증 필요'});return true;}
    try{
      if(request.method==='GET'){sendJson(response,200,await operationsOverview(pool));return true;}
      if(request.method==='POST'){requireLocalConfirmation(request);const body=await readJsonBody(request,24*1024*1024);sendJson(response,200,await operationsCommand(pool,mediaRoot,request.localReviewerId,body));return true;}
    }catch(error){sendJson(response,error.statusCode||(error.code==='23503'?409:500),{error:error.statusCode?error.message:'로컬 운영 작업 실패'});return true;}
  }

  if(pathname==='/api/local/indoor'){
    try{
      if(request.method==='GET'){sendJson(response,200,await listIndoor(pool));return true;}
      if(request.method==='POST'){requireLocalConfirmation(request);const body=await readJsonBody(request,12*1024*1024);const actor=request.localReviewerId??localReviewerId,authenticated=Boolean(request.localReviewerId);
        if(body.action==='analyze_plan'){sendJson(response,200,await analyzeFloorPlan(pool,mediaRoot,actor,body,authenticated));return true;}
        if(body.action==='review_redraw'){sendJson(response,200,await reviewFloorRedraw(pool,actor,body,authenticated));return true;}
        if(body.action==='resolve_floor_gap'){sendJson(response,200,await resolveFloorRedrawGap(pool,actor,body,authenticated));return true;}
        if(['activate_replacement','activate_mapped_replacement','cancel_replacement','propose_migration_node','propose_migration_edge'].includes(body.action)){sendJson(response,200,await floorReplacementCommand(pool,actor,body,authenticated));return true;}
        if(['create_walkable_area','review_walkable_area'].includes(body.action)){sendJson(response,200,await walkableAreaCommand(pool,actor,body,authenticated));return true;}
        if(body.action==='review_facility'){sendJson(response,200,await reviewFacility(pool,actor,body,authenticated));return true;}
        if(body.action==='review_room_label'){sendJson(response,200,await reviewRoomLabel(pool,actor,body,authenticated));return true;}
        if(body.action==='upload_and_analyze'||body.action==='upload_draft_and_analyze'){const plan=await indoorCommand(pool,mediaRoot,actor,{...body,action:body.action==='upload_draft_and_analyze'?'upload_replacement_draft':'upload_plan'},authenticated);try{const analysis=await analyzeFloorPlan(pool,mediaRoot,actor,{planId:plan.id,roi:body.roi,quad:body.quad},authenticated);sendJson(response,200,{plan,analysis});}catch(e){sendJson(response,200,{plan,analysis:{status:'HOLD',quality:{resubmitReasons:[{message:e.statusCode?e.message:'분석기 준비 상태 확인 필요'}]}}});}return true;}
        sendJson(response,200,await indoorCommand(pool,mediaRoot,actor,body,authenticated));return true;}
    }catch(error){sendJson(response,error.statusCode||(error.code==='23505'?409:500),{error:error.statusCode?error.message:'로컬 실내 작업 실패'});return true;}
  }

  if(pathname==='/api/local/shared-structures'){
    try{if(request.method==='GET'){sendJson(response,200,await listSharedStructures(pool));return true;}if(request.method==='POST'){requireLocalConfirmation(request);sendJson(response,200,await sharedStructureCommand(pool,request.localReviewerId??localReviewerId,await readJsonBody(request),Boolean(request.localReviewerId)));return true;}}catch(e){sendJson(response,e.statusCode||500,{error:e.statusCode?e.message:'공유 구조 검토 실패'});return true;}
  }
  if(pathname==='/api/local/construction-zones'){
    try{if(request.method==='GET'){sendJson(response,200,await listConstructionZones(pool));return true;}if(request.method==='POST'){requireLocalConfirmation(request);sendJson(response,200,await constructionZoneCommand(pool,request.localReviewerId??localReviewerId,await readJsonBody(request),Boolean(request.localReviewerId)));return true;}}catch(e){sendJson(response,e.statusCode||500,{error:e.statusCode?e.message:'공사 구역 검토 실패'});return true;}
  }
  if(pathname==='/api/local/outdoor-walkable-areas'){
    try{if(request.method==='GET'){sendJson(response,200,await listOutdoorWalkableAreas(pool));return true;}if(request.method==='POST'){requireLocalConfirmation(request);const actor=request.localReviewerId??localReviewerId;sendJson(response,200,await outdoorWalkableAreaCommand(pool,actor,await readJsonBody(request),Boolean(request.localReviewerId)));return true;}}catch(e){sendJson(response,e.statusCode||500,{error:e.statusCode?e.message:'실외 개방형 보행 영역 처리 실패'});return true;}
  }
  if(pathname==='/api/local/outdoor-survey'){
    try{
     if(request.method==='GET'){sendJson(response,200,await loadCampusOutdoorSurvey());return true;}
     if(request.method==='POST'){requireLocalConfirmation(request);const body=await readJsonBody(request);const actor=request.localReviewerId??localReviewerId,authenticated=Boolean(request.localReviewerId);if(body.action==='stage'){sendJson(response,200,await stageCampusSurvey(pool,actor,authenticated));return true;}if(body.action==='review'){sendJson(response,200,await reviewCampusSurveyCandidate(pool,actor,body,authenticated));return true;}if(body.action==='review_batch'){sendJson(response,200,await reviewCampusSurveyBatch(pool,actor,body,authenticated));return true;}if(['propose_manual_node','propose_manual_edge'].includes(body.action)){sendJson(response,200,await proposeCampusSurveyCorrection(pool,actor,body,authenticated));return true;}if(body.action==='stage_station_approach'){sendJson(response,200,await stageStationAccessApproach(pool,actor,body,authenticated));return true;}if(body.action==='stage_approach'){sendJson(response,200,await stageKnownAccessApproach(pool,actor,body,authenticated));return true;}if(body.action==='review_landmark'){sendJson(response,200,await reviewCampusSurveyLandmark(pool,actor,body,authenticated));return true;}throw Object.assign(new Error('지원하지 않는 교내 조사 명령'),{statusCode:400});}
    }catch(e){sendJson(response,e.statusCode||500,{error:e.statusCode?e.message:'캠퍼스 조사 후보 저장 실패'});return true;}
  }
  if(pathname==='/api/local/outdoor-survey/candidates'&&request.method==='GET'){sendJson(response,200,await listCampusSurveyCandidates(pool));return true;}
  if (request.method === 'GET' && pathname === '/api/local/outdoor-candidates') {
    try {
      sendJson(response, 200, await queryOutdoorCandidateDashboard());
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message });
    }
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/local/outdoor-candidates/generate-nodes') {
    try {
      requireLocalConfirmation(request);
      sendJson(response, 202, await startOutdoorNodeCandidateJob(await readJsonBody(request, 5 * 1024 * 1024)));
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message });
    }
    return true;
  }

  const outdoorNodeJobMatch = pathname.match(/^\/api\/local\/outdoor-candidates\/jobs\/([0-9a-f-]+)$/i);
  if (request.method === 'GET' && outdoorNodeJobMatch) {
    try {
      sendJson(response, 200, await queryOutdoorNodeJob(outdoorNodeJobMatch[1]));
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message });
    }
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/local/outdoor-candidates/osm-paths') {
    try {
      requireLocalConfirmation(request);
      sendJson(response, 200, await fetchOsmWalkingPaths(await readJsonBody(request)));
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message });
    }
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/local/outdoor-candidates/manual-node') {
    try {
      requireLocalConfirmation(request);
      sendJson(response, 200, await createManualOutdoorNodeCandidate(await readJsonBody(request)));
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message });
    }
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/local/outdoor-candidates/generate-edges') {
    try {
      requireLocalConfirmation(request);
      sendJson(response, 200, await createOutdoorEdgeCandidate(await readJsonBody(request)));
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message });
    }
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/local/outdoor-candidates/connect-adjacent') {
    try {
      requireLocalConfirmation(request);
      sendJson(response, 200, await connectAdjacentApprovedNodes());
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message });
    }
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/local/outdoor-candidates/review') {
    try {
      requireLocalConfirmation(request);
      sendJson(response, 200, await reviewOutdoorCandidate(await readJsonBody(request), request.localReviewerId ?? localReviewerId,Boolean(request.localReviewerId)));
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message, code: error.code || null });
    }
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/local/overview') {
    try {
      sendJson(response, 200, await queryOverview());
    } catch (error) {
      sendJson(response, 503, {
        connection: { state: 'ERROR' },
        error: 'Local database is unavailable.',
        detail: error.message
      });
    }
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/local/migration-plan') {
    sendJson(response, 200, legacyPlan);
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/local/validation-runs') {
    sendJson(response, 200, { running: validationRunning, runs: recentRuns });
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/local/tables') {
    sendJson(response, 200, { tables: tableCatalog });
    return true;
  }

  if (request.method === 'GET' && pathname.startsWith('/api/local/tables/')) {
    const tableName = decodeURIComponent(pathname.slice('/api/local/tables/'.length));
    try {
      const url = new URL(request.url || '/', `http://${request.headers.host || `${host}:${port}`}`);
      sendJson(response, 200, await queryTableDetail(
        tableName,
        url.searchParams.get('limit'),
        url.searchParams.get('offset')
      ));
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message });
    }
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/local/validation/run') {
    if (request.headers['x-local-validation'] !== 'true') {
      sendJson(response, 403, { error: 'Local validation confirmation header is required.' });
      return true;
    }
    try {
      sendJson(response, 200, await runIntegrationValidation());
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message });
    }
    return true;
  }

  return false;
}

async function serveStatic(response, pathname) {
  const legacyRedirects = new Map([
    ['/html/admin/admin_dashboard.html','/html/admin/local/admin_dashboard.html'],
    ['/html/admin/admin_nodes.html','/html/admin/local/outdoor_candidate_validation.html'],
    ['/html/admin/admin_edges.html','/html/admin/local/outdoor_candidate_validation.html'],
    ['/html/admin/outdoor/admin_outdoor_map.html','/html/admin/local/outdoor_candidate_validation.html'],
    ['/html/admin/outdoor/admin_elevation_editor.html','/html/admin/local/campus_outdoor_survey.html'],
    ['/html/admin/indoor/admin_indoor.html','/html/admin/local/local_indoor.html'],
    ['/html/admin/indoor/admin_indoor_reconstruction.html','/html/admin/local/local_indoor.html'],
    ['/html/admin/indoor/transfer_edges.html','/html/admin/local/local_indoor.html'],
    ['/html/admin/admin_spatial_analysis.html','/html/admin/local/admin_spatial_analysis.html'],
    ['/html/admin/admin_hardware_mgmt.html','/html/admin/local/local_operations.html?view=hardware'],
    ['/html/admin/admin_camera_map.html','/html/admin/local/local_operations.html?view=camera'],
    ['/html/admin/admin_vision_control.html','/html/admin/local/local_operations.html?view=vision'],
    ['/html/admin/admin_device_log.html','/html/admin/local/local_operations.html?view=logs'],
    ['/html/admin/admin_firmwareupdate.html','/html/admin/local/admin_firmware.html'],
    ['/html/admin/admin_occupancy.html','/html/admin/local/local_operations.html?view=occupancy'],
    ['/html/admin/sadmin.html','/html/admin/local/local_accounts.html'],
    ['/html/admin/admin_signup.html','/html/admin/local/local_accounts.html']
  ]);
  if(legacyRedirects.has(pathname)){applySecurityHeaders(response);response.writeHead(302,{Location:legacyRedirects.get(pathname)});response.end();return;}
  const requestedPath = pathname === '/' ? '/index.html' : pathname;
  let decoded;
  try { decoded = decodeURIComponent(requestedPath); } catch { sendJson(response,400,{error:'Invalid path.'});return; }
  if (!/^\/(?:index\.(?:html|css|js)|admin\.css|(?:html|css|js|assets|mobile)\/[^?#]+)$/.test(decoded) || decoded.split('/').some(part=>part.startsWith('.'))) {sendJson(response,404,{error:'Not found.'});return;}
  const absolutePath = path.resolve(workspaceRoot, `.${decoded}`);
  const relative = path.relative(workspaceRoot, absolutePath);

  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    sendJson(response, 403, { error: 'Forbidden path.' });
    return;
  }

  try {
    const actual = await realpath(absolutePath);
    if (!actual.startsWith(workspaceRoot + path.sep)) throw new Error('Forbidden path');
    const fileStat = await stat(actual);
    if (!fileStat.isFile()) throw new Error('Not a file');
    if (!mimeTypes.has(path.extname(actual).toLowerCase())) throw new Error('Unsupported file');
    applySecurityHeaders(response);
    // Older public map pages use Leaflet and fonts; keep local administration strict.
    if (!decoded.startsWith('/html/admin/local/') && /\.html$/i.test(decoded)) response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://unpkg.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://fonts.googleapis.com; font-src 'self' data: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://fonts.gstatic.com; img-src 'self' data: https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://unpkg.com; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    response.writeHead(200, {
      'Content-Type': mimeTypes.get(path.extname(actual).toLowerCase()) || 'application/octet-stream',
      'Content-Length': fileStat.size
    });
    createReadStream(actual).pipe(response);
  } catch {
    sendJson(response, 404, { error: 'Not found.' });
  }
}

async function handleCampusApi(request, response, pathname) {
  try {
    if(request.method==='GET' && pathname==='/api/campus/runtime'){sendJson(response,200,await localRuntimeStatus(pool,{passwordConfigured:Boolean(process.env.LOCAL_DB_PASSWORD)}));return;}
    if(request.method==='GET' && pathname==='/api/campus/events') {
      if(snapshotListeners.size>=64){sendJson(response,503,{error:'Local event listener limit'});return;}
      applySecurityHeaders(response);response.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive'});response.write(': ready\n\n');
      snapshotListeners.add(response);const heartbeat=setInterval(()=>{if(!response.destroyed)response.write(': keepalive\n\n');},15000);heartbeat.unref();
      response.on('close',()=>{clearInterval(heartbeat);snapshotListeners.delete(response);});return;
    }
    if(request.method==='GET' && pathname==='/api/campus/context'){
      const context=prepareMapContextResponse(await loadCampusMapContext());
      applySecurityHeaders(response);response.setHeader('Cache-Control','public, max-age=300');response.setHeader('Vary','Accept-Encoding');response.setHeader('ETag',context.etag);
      if(matchesMapContextEtag(request.headers['if-none-match'],context.etag)){response.writeHead(304);response.end();return;}
      const gzip=acceptsGzip(request.headers['accept-encoding']),payload=gzip?context.gzip:context.body;
      if(gzip)response.setHeader('Content-Encoding','gzip');
      response.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':payload.byteLength});response.end(payload);return;
    }
    if (request.method === 'GET' && pathname === '/api/campus/snapshot') {
      const entry = await publicSnapshot.read();
      applySecurityHeaders(response);
      response.setHeader('ETag', entry.etag);
      response.setHeader('Cache-Control','private, no-cache');
      if(request.headers['if-none-match']===entry.etag){response.writeHead(304);response.end();return;}
      response.writeHead(200, {'Content-Type':'application/json; charset=utf-8'});response.end(entry.body);return;
    }
    if(request.method==='GET' && (pathname.startsWith('/api/campus/floor-redraw/') || pathname.startsWith('/api/campus/floor-image/'))) {
      let id=pathname.split('/').at(-1);if(!/^[0-9a-f-]{36}$/i.test(id))throw Object.assign(new Error('Not found.'),{statusCode:404});
      if(pathname.startsWith('/api/campus/floor-image/')){const row=(await pool.query(`select id from campus_geo.floor_reconstructions where source_plan_id=$1 and is_active and status='APPROVED'`,[id])).rows[0];if(!row)throw Object.assign(new Error('승인된 재도면이 없습니다.'),{statusCode:404});id=row.id;}
      const svg=await floorRedrawSvg(pool,id);applySecurityHeaders(response);response.writeHead(200,{'Content-Type':'image/svg+xml; charset=utf-8'});response.end(svg);return;
    }
    if(request.method==='GET' && pathname==='/api/campus/auth/session') {sendJson(response,200,{user:await localAuth.getUser(request),configured:localAuth.configured});return;}
    if(request.method==='POST' && pathname==='/api/campus/auth/login') {sendJson(response,200,{user:await localAuth.login(request,response,await readJsonBody(request,16384))});return;}
    if(request.method==='POST' && pathname==='/api/campus/auth/logout') {localAuth.revoke(request,response);sendJson(response,200,{user:null});return;}
    if(pathname==='/api/campus/admin/accounts') {
      if(!localAuth.databaseAuth){sendJson(response,503,{error:'로컬 DB 인증 모드가 필요합니다.'});return;}
      const user=await localAuth.getUser(request);
      if(!user){sendJson(response,401,{error:'관리자 로그인 필요'});return;}
      if(request.method==='GET'){sendJson(response,200,{accounts:await listAccounts(pool,user)});return;}
      if(request.method==='POST'){sendJson(response,200,{account:await changeAccount(pool,user,await readJsonBody(request,16384))});return;}
    }

    sendJson(response,404,{error:'Unknown campus endpoint.'});
  } catch(error){sendJson(response,error.statusCode || (error.code==='ENOENT'?404:503),{error:error.statusCode?error.message:'Local data unavailable.'});}
}

const allowedHosts = new Set([`127.0.0.1:${port}`,`localhost:${port}`,`[::1]:${port}`]);
const server = createServer(async (request, response) => {
  try {
    const authority=request.headers.host;
    if(!allowedHosts.has(authority)){sendJson(response,403,{error:'Loopback host required.'});return;}
    if(request.headers.origin && request.headers.origin!==`http://${authority}`){sendJson(response,403,{error:'Same origin required.'});return;}
    if(request.headers['sec-fetch-site']==='cross-site'){sendJson(response,403,{error:'Same origin required.'});return;}
    const url = new URL(request.url || '/', `http://${authority}`);
    if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/local/')) {
      applySecurityHeaders(response);response.writeHead(204);response.end();return;
    }
    if(url.pathname.startsWith('/api/campus/')){await handleCampusApi(request,response,url.pathname);return;}
    if (url.pathname.startsWith('/api/local/')) {
      if(localAuth.configured){const user=await localAuth.getUser(request);if(!user){sendJson(response,401,{error:'로컬 관리자 로그인 필요'});return;}request.localReviewerId=user.id;}
      const handled = await handleApi(request, response, url.pathname);
      if (!handled) sendJson(response, 404, { error: 'Unknown local API endpoint.' });
      if(request.method==='POST'&&response.statusCode<400)notifySnapshotChanged();
      return;
    }
    if (!['GET', 'HEAD'].includes(request.method || 'GET')) {sendJson(response,405,{error:'Method not allowed.'});return;}
    await serveStatic(response, url.pathname);
  } catch(error){if(!response.headersSent)sendJson(response,503,{error:'Local server unavailable.'});else response.destroy();}
});

server.listen(port, host, () => {
  console.log(`CAMPUS FLOW local validation: http://${host}:${port}`);
});

async function shutdown() {
  for(const r of snapshotListeners)r.end();
  server.close();
  await pool.end();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
