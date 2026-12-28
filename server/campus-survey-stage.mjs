import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {buildCampusOutdoorSurvey} from './campus-outdoor-survey.mjs';
import {insertNormalizedNodeCandidates} from './outdoor-path-evidence.mjs';
const file=new URL('../database/seed/dgu-seoul-campus-outdoor-osm-evidence.json',import.meta.url);
const topoFile=new URL('../database/seed/dgu-seoul-topographic-elevation-evidence.json',import.meta.url);
const footprintsFile=new URL('../database/seed/dgu-seoul-campus-building-footprints-osm-evidence.json',import.meta.url);
const err=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const NODE_GENERATOR='21000000-0000-0000-0000-000000000021';
const EDGE_GENERATOR='21000000-0000-0000-0000-000000000022';
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const uuid=v=>{if(typeof v!=='string'||!UUID.test(v))throw err('식별자 오류');return v;};
const CAMPUS='10000000-0000-0000-0000-000000000001';
async function authorize(c,actor,authenticated){uuid(actor);if(authenticated){const r=await c.query("select id from campus_flow.admin_principals where id=$1 and is_active and role in ('APPROVER','SUPER_ADMIN') for share",[actor]);if(!r.rowCount)throw err('현재 확인 권한 필요',403);}}
async function tx(pool,actor,authenticated,work){const c=await pool.connect();try{await c.query('begin');await authorize(c,actor,authenticated);const r=await work(c);await c.query('commit');return r;}catch(e){await c.query('rollback').catch(()=>{});throw e;}finally{c.release();}}
async function audit(c,actor,action,id,data){await c.query(`insert into campus_flow.audit_events(actor_id,action,target_type,target_id,risk_level,approval_required,after_state,reason) values((select id from campus_flow.admin_principals where id=$1),$2,'campus_survey',$3,'HIGH',true,$4::jsonb,'Explicit campus outdoor survey review')`,[actor,action,id,JSON.stringify(data)]);}
export async function stageCampusSurvey(pool,actor,authenticated=false){
 const optional=p=>readFile(p).catch(e=>{if(e.code==='ENOENT')return null;throw e;});const [bytes,topoBytes,footprintBytes]=await Promise.all([readFile(file),optional(topoFile),optional(footprintsFile)]);const hash=createHash('sha256').update(bytes).update(topoBytes??Buffer.alloc(0)).update(footprintBytes??Buffer.alloc(0)).digest('hex'),evidence=JSON.parse(bytes),topography=topoBytes?JSON.parse(topoBytes):null,survey=buildCampusOutdoorSurvey(evidence,topography,footprintBytes?JSON.parse(footprintBytes):null);
 const boundary=evidence.campusBoundary.geometry;if(!boundary||!['Polygon','MultiPolygon'].includes(boundary.type))throw err('교내 경계 원본 기하 검증이 필요합니다.',409);
 const rawPaths=survey.edges.map(e=>({id:e.id,coordinates:e.coordinates}));
 return tx(pool,actor,authenticated,async c=>{
  await c.query('select pg_advisory_xact_lock(hashtext($1))',['campus-outdoor-survey:'+hash]);
  const existing=(await c.query('select * from campus_geo.campus_survey_imports where campus_id=$1 and evidence_sha256=$2',[CAMPUS,hash])).rows[0];if(existing)return {...existing,duplicate:true};
  const scope=(await c.query(`insert into campus_flow.service_areas(campus_id,code,name,country_code,administrative_level,boundary,source_ref) select $1,$2,$3,'KR','CAMPUS_NAVIGATION_SCOPE',st_multi(st_setsrid(st_geomfromgeojson($4::jsonb),4326)), $5::jsonb where st_isvalid(st_setsrid(st_geomfromgeojson($4::jsonb),4326)) returning id`,[CAMPUS,'DGU-OSM-SURVEY-'+hash.slice(0,12),'동국대 캠퍼스 지도 검토 '+hash.slice(0,8),JSON.stringify(boundary),JSON.stringify({boundarySource:evidence.campusBoundary.sourceUrl,evidenceSha256:hash,notAdministrativeBoundary:true,reviewRequired:true})])).rows[0];if(!scope)throw err('캠퍼스 영역 원본 기하 오류',409);
  const source=(await c.query(`insert into campus_flow.map_sources(campus_id,provider,source_version,attribution,metadata) values($1,'OSM_CAMPUS_SURVEY',$2,$3,$4::jsonb) returning id`,[CAMPUS,hash,survey.attribution.attribution,JSON.stringify({license:survey.attribution,scope:'CAMPUS_ONLY_REVIEW_REQUIRED',boundary:evidence.campusBoundary.sourceUrl,elevationPolicy:evidence.elevationPolicy,topographicElevation:survey.topographicElevation})])).rows[0];
  const paths=survey.edges.map(e=>({id:e.id,kind:e.kind,geometry:{type:'LineString',coordinates:e.coordinates},tags:{sourceWayId:e.sourceWayId,sourceVersion:e.sourceVersion,sourceUrl:e.sourceUrl,reviewStatus:e.reviewStatus,gradeStatus:e.gradeStatus}}));
  // Stored survey edges must be covered by exactly the surveyed campus scope.
  const count=(await c.query(`select count(*)::int n from jsonb_to_recordset($1::jsonb) as r(id text,geometry jsonb) join campus_flow.service_areas a on a.id=$2 where st_coveredby(st_setsrid(st_geomfromgeojson(r.geometry),4326),a.boundary)`,[JSON.stringify(paths),scope.id])).rows[0].n;
  if(count!==paths.length)throw err('캠퍼스 경계를 벗어난 후보가 있습니다.',409);
  await c.query(`insert into campus_flow.map_source_paths(map_source_id,external_id,path_kind,path_geometry,tags) select $1,r.id,r.kind,st_setsrid(st_geomfromgeojson(r.geometry),4326),r.tags from jsonb_to_recordset($2::jsonb) as r(id text,kind text,geometry jsonb,tags jsonb)`,[source.id,JSON.stringify(paths)]);
  for(const [id,key,algorithm] of [[NODE_GENERATOR,'CAMPUS_SURVEY_NODE','OSM_SHARED_SOURCE_NODE'],[EDGE_GENERATOR,'CAMPUS_SURVEY_SEGMENT','OSM_CONSECUTIVE_SOURCE_SEGMENT']])await c.query(`insert into campus_flow.generator_versions(id,generator_key,version,algorithm,feature_schema,parameters) values($1,$2,'CAMPUS_SURVEY_V1',$3,'{"coordinate":"WGS84"}','{"approval":"EXPLICIT_REVIEW_REQUIRED"}') on conflict(generator_key,version) do nothing`,[id,key,algorithm]);
  const job=(await c.query(`insert into campus_flow.processing_jobs(job_type,status,generator_version_id,input_version,input_payload,started_at) values('DGU_CAMPUS_SURVEY_STAGE','RUNNING',$1,'CAMPUS_SURVEY_V1',$2::jsonb,now()) returning id`,[NODE_GENERATOR,JSON.stringify({evidenceSha256:hash,serviceAreaId:scope.id,mapSourceId:source.id})])).rows[0];
  const byNode=new Map();for(const edge of survey.edges){for(const [node,idx] of [[edge.from,0],[edge.to,1]]){let list=byNode.get(node);if(!list)byNode.set(node,list=[]);list.push({pathId:edge.id,sourceIndex:idx,coordinates:edge.coordinates});}}
  const poisByNode=new Map();for(const p of survey.pois)if(p.attachedNetworkNodeId&&String(p.attachedNetworkNodeId)===String(p.sourceId))poisByNode.set(String(p.sourceId),p);
  const nodes=survey.nodes.map(n=>{const list=byNode.get(n.id)||[],poi=poisByNode.get(n.id),kind=poi&&(poi.type==='CAMPUS_GATE'||poi.type==='BUILDING_ENTRY_CANDIDATE')?'ENTRANCE':list.length>=3?'INTERSECTION':'WAYPOINT';return {key:'osm-node-'+n.id,coordinate:n.coordinate,score:.75,featureSet:{scope:'OUTDOOR',method:'OSM_SHARED_NODE'},payload:{scope:'OUTDOOR',method:'OSM_CAMPUS_SURVEY',sourceNodeId:n.id,kind,name:poi?.name||'교내 보행 노드 '+n.id,coordinate:n.coordinate,serviceAreaId:scope.id,evidenceSha256:hash,sourceElevationM:n.elevationM,estimatedElevationM:n.estimatedElevationM,coarseDemElevationM:n.coarseDemElevationM,topographicEstimateM:n.topographicEstimateM,topographicSupport:n.topographicSupport,elevationQuality:n.elevationQuality,sourcePaths:list.map(v=>({id:v.pathId,coordinates:v.coordinates})),pathRefs:list.map(v=>({pathId:v.pathId,sourceIndex:v.sourceIndex}))}};});
  const written=await insertNormalizedNodeCandidates(c,{campusId:CAMPUS,generatorId:NODE_GENERATOR,jobId:job.id,rawPaths,candidates:nodes,mapSourceId:source.id,algorithmVersion:'OSM_SHARED_SOURCE_NODE_V1'});
  const ids=new Map(survey.nodes.map((n,i)=>[n.id,written.candidateIds[i]]));
  const edgeRecords=survey.edges.map(e=>({id:randomUUID(),geometry:{type:'LineString',coordinates:e.coordinates},payload:{...e,scope:'OUTDOOR',method:'OSM_CAMPUS_SURVEY',serviceAreaId:scope.id,evidenceSha256:hash,fromCandidateId:ids.get(e.from),toCandidateId:ids.get(e.to),sourceKey:hash+':'+e.id}}));
  await c.query(`insert into campus_flow.candidates(id,campus_id,entity_kind,generator_version_id,processing_job_id,candidate_score,feature_set,original_geometry,original_payload) select r.id,$1,'EDGE',$2,$3,.65,'{"scope":"OUTDOOR","method":"OSM_CONSECUTIVE_SOURCE_SEGMENT"}',st_setsrid(st_geomfromgeojson(r.geometry),4326),r.payload from jsonb_to_recordset($4::jsonb) as r(id uuid,geometry jsonb,payload jsonb)`,[CAMPUS,EDGE_GENERATOR,job.id,JSON.stringify(edgeRecords)]);
  const imported=(await c.query(`insert into campus_geo.campus_survey_imports(campus_id,evidence_sha256,job_id,service_area_id,map_source_id,source_ref,node_count,edge_count,poi_count,footprint_count,created_by) values($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11) returning *`,[CAMPUS,hash,job.id,scope.id,source.id,JSON.stringify({license:survey.attribution,elevationPolicy:evidence.elevationPolicy,topographicElevation:survey.topographicElevation}),nodes.length,edgeRecords.length,survey.pois.length,survey.buildingFootprints.length,actor])).rows[0];
  const pois=survey.pois.map(p=>({source_id:String(p.sourceId),poi_kind:p.type,name:p.name??null,lng:p.lon,lat:p.lat,candidate_id:p.attachedNetworkNodeId?ids.get(String(p.attachedNetworkNodeId))??null:null,source_ref:p}));
  await c.query(`insert into campus_geo.campus_survey_pois(import_id,source_id,poi_kind,name,position,shared_node_candidate_id,source_ref) select $1,r.source_id,r.poi_kind,r.name,st_setsrid(st_makepoint(r.lng,r.lat),4326),r.candidate_id,r.source_ref from jsonb_to_recordset($2::jsonb) as r(source_id text,poi_kind text,name text,lng double precision,lat double precision,candidate_id uuid,source_ref jsonb)`,[imported.id,JSON.stringify(pois)]);
  if(survey.buildingFootprints.length){
   const rows=survey.buildingFootprints.map(f=>({source_way_id:String(f.id),name:f.name??null,geometry:f.geometry,building_code:f.officialBuildingCode,source_ref:f}));
   const writtenFootprints=await c.query(`insert into campus_geo.campus_survey_footprints(import_id,source_way_id,name,geometry,suggested_building_id,source_ref) select $1,r.source_way_id,r.name,g.geom,b.id,r.source_ref from jsonb_to_recordset($2::jsonb) as r(source_way_id text,name text,geometry jsonb,building_code text,source_ref jsonb) cross join lateral(select st_setsrid(st_geomfromgeojson(r.geometry),4326) geom)g left join campus_flow.buildings b on b.campus_id=$3 and b.code=r.building_code join campus_flow.service_areas a on a.id=$4 where st_isvalid(g.geom) and st_coveredby(g.geom,a.boundary)`,[imported.id,JSON.stringify(rows),CAMPUS,scope.id]);
   if(writtenFootprints.rowCount!==rows.length)throw err('건물 footprint 경계 또는 형상 오류',409);
  }
  await c.query(`update campus_flow.processing_jobs set status='SUCCEEDED',completed_at=now(),output_summary=$2::jsonb where id=$1`,[job.id,JSON.stringify({nodeCount:nodes.length,edgeCount:edgeRecords.length,poiCount:pois.length,publicActivation:false})]);
  await audit(c,actor,'LOCAL_CAMPUS_SURVEY_STAGE',imported.id,{evidenceSha256:hash,nodeCount:nodes.length,edgeCount:edgeRecords.length,poiCount:pois.length,publicActivation:false});
  return imported;
 });
}
export async function listCampusSurveyCandidates(pool){
 const r=(await pool.query('select * from campus_geo.campus_survey_imports where campus_id=$1 order by created_at desc limit 1',[CAMPUS])).rows[0];if(!r)return {import:null,candidates:[],pois:[],footprints:[],buildings:[]};
 const [c,p,f,b]=await Promise.all([pool.query(`select id,entity_kind::text,status::text,original_payload-array['sourcePathManifest','pathRefs','fullPayloadHash','evidenceEncoding'] as original_payload,promoted_node_id,promoted_edge_id from campus_flow.candidates where processing_job_id=$1 order by entity_kind,id`,[r.job_id]),pool.query(`select p.source_id,p.poi_kind,p.name,st_asgeojson(p.position)::jsonb->'coordinates' as coordinate,p.shared_node_candidate_id,p.source_ref,v.label as reviewed_label,v.poi_kind as reviewed_kind,v.routing_node_id,v.building_id from campus_geo.campus_survey_pois p left join campus_geo.current_survey_poi_reviews v using(import_id,source_id) where p.import_id=$1 order by p.poi_kind,p.source_id`,[r.id]),pool.query(`select f.source_way_id,f.name,f.suggested_building_id,f.source_ref,rv.building_id as reviewed_building_id from campus_geo.campus_survey_footprints f left join campus_geo.current_survey_footprint_reviews rv using(import_id,source_way_id) where f.import_id=$1 order by f.source_way_id`,[r.id]),pool.query('select id,code,name from campus_flow.buildings where campus_id=$1 order by name',[CAMPUS])]);return {import:r,candidates:c.rows,pois:p.rows,footprints:f.rows,buildings:b.rows};
}
export {NODE_GENERATOR,EDGE_GENERATOR};

const ACCESS=new Set(['UNKNOWN','VERIFIED_ACCESSIBLE','VERIFIED_INACCESSIBLE']);
function finite(v,min,max,label){if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max)throw err(label+' 범위 오류');return v;}
export async function reviewCampusSurveyCandidate(pool,actor,body,authenticated=false){
 const id=uuid(body.candidateId),decision=String(body.decision||'');
 if(!['APPROVED','REJECTED'].includes(decision))throw err('명시적인 후보 검토 결정 필요');
 if(decision==='APPROVED'&&body.confirmObserved!==true)throw err('실제 통행 및 위치 검토 확인 필요');
 const reason=String(body.reason||'').trim().slice(0,500);if(!reason)throw err('검토 근거를 입력하십시오.');
 return tx(pool,actor,authenticated,async c=>{
  const v=(await c.query(`select x.*,i.service_area_id,i.evidence_sha256 from campus_flow.candidates x join campus_geo.campus_survey_imports i on i.job_id=x.processing_job_id where x.id=$1 and x.campus_id=$2 and x.generator_version_id=any($3::uuid[]) for update of x`,[id,CAMPUS,[NODE_GENERATOR,EDGE_GENERATOR]])).rows[0];if(!v||v.status!=='CANDIDATE')throw err('검토 대기 중인 캠퍼스 조사 후보가 아닙니다.',409);
  const p=v.original_payload;
  if(decision==='REJECTED'){await c.query('select campus_flow.record_candidate_decision($1,$2::campus_flow.candidate_status,$3,null,null,$4)',[id,decision,actor,reason]);await audit(c,actor,'LOCAL_CAMPUS_SURVEY_REJECT',id,{reason});return {id,decision};}
  const accessibility=body.accessibilityStatus||'UNKNOWN';if(!ACCESS.has(accessibility))throw err('접근성 검토 상태 오류');
  const accessible=accessibility==='VERIFIED_ACCESSIBLE';
  let promotedId=null,elevationStatus=null,elevationM=null,gradeStatus=null,slope=null,direction=null;
  if(v.entity_kind==='NODE'){
   elevationStatus=body.elevationStatus||'UNKNOWN';
   if(elevationStatus==='OSM_TAG_REVIEWED'){if(p.sourceElevationM==null)throw err('해당 원본에 수치 고도가 없습니다.',409);elevationM=finite(p.sourceElevationM,-500,9000,'원천 고도');}
   else if(elevationStatus==='MEASURED')elevationM=finite(body.elevationM,-500,9000,'실측 고도');
   else if(elevationStatus!=='UNKNOWN')throw err('고도 검토 상태 오류');
   await c.query('select pg_advisory_xact_lock(hashtext($1))',['survey-node:'+p.sourceNodeId]);
   const dup=await c.query(`select 1 from campus_flow.routing_nodes n where n.campus_id=$1 and n.scope='OUTDOOR' and n.is_active and (n.source_position->>'sourceNodeId'=$2 or st_equals(n.position,(select original_geometry from campus_flow.candidates where id=$3))) limit 1`,[CAMPUS,p.sourceNodeId,id]);if(dup.rowCount)throw err('이미 활성화된 동일 원본/좌표 노드가 있습니다. 재정합 검토 필요.',409);
   const name=String(body.verifiedName||p.name).trim().slice(0,100);if(!name)throw err('확인된 노드 이름 필요');
   await c.query('select campus_flow.record_candidate_decision($1,$2::campus_flow.candidate_status,$3,null,null,$4)',[id,decision,actor,reason]);
   const inserted=await c.query(`insert into campus_flow.routing_nodes(campus_id,service_area_id,code,name,scope,kind,coordinate_space,position,source_position,elevation_m,estimated_elevation_m,elevation_quality,accessible,accessibility_status,source_kind,source_version,approved_at,approved_by) select $1,$2,$3,$4,'OUTDOOR',$5,'WGS84',x.original_geometry,$6::jsonb,$7,$8,$9,$10,$11,'MAP',$12,now(),$13 from campus_flow.candidates x join campus_flow.service_areas a on a.id=$2 and a.campus_id=$1 and a.is_active and st_coveredby(x.original_geometry,a.boundary) where x.id=$14 and not exists(select 1 from campus_ops.current_construction_zones z where z.campus_id=$1 and st_intersects(z.geometry,x.original_geometry)) returning id`,[CAMPUS,v.service_area_id,'OUT-OSM-'+id,name,p.kind,JSON.stringify(p),elevationM,p.estimatedElevationM??null,elevationStatus,accessible,accessibility,v.evidence_sha256,actor,id]);
   if(!inserted.rowCount)throw err('노드가 승인된 캠퍼스 검토 경계 안에 없습니다.',409);promotedId=inserted.rows[0].id;await c.query('update campus_flow.candidates set promoted_node_id=$2 where id=$1',[id,promotedId]);
  }else if(v.entity_kind==='EDGE'){
   if(p.kind==='STAIRS'&&accessible)throw err('계단 구간을 휠체어 접근 가능으로 확정할 수 없습니다.');
   direction=body.direction;if(!['BIDIRECTIONAL','FORWARD','REVERSE'].includes(direction))throw err('실제 보행 통행 방향을 명시하십시오.');
   gradeStatus=body.gradeStatus||'UNKNOWN';
   if(gradeStatus==='COARSE_ESTIMATE'){if(p.coarseDemGradeRatio==null||p.lengthM<30)throw err('이 구간은 DEM 해상도에 맞는 경사 추정치가 없습니다.',409);slope=finite(p.coarseDemGradeRatio,-2,2,'추정 경사');}
   else if(gradeStatus==='TOPOGRAPHIC_TIN_ESTIMATE'){if(p.estimatedTopoGradeRatio==null||p.lengthM<20)throw err('이 구간은 수치지형도 보간 경사 적용 기준 미충족입니다.',409);slope=finite(p.estimatedTopoGradeRatio,-2,2,'지형도 추정 경사');}
   else if(gradeStatus==='OSM_TAG_REVIEWED'){if(p.slopeRatio==null)throw err('OSM에 수치 경사가 없습니다.',409);slope=finite(p.slopeRatio,-2,2,'원천 경사');}
   else if(gradeStatus==='MEASURED')slope=finite(body.slopeRatio,-2,2,'실측 경사');
   else if(gradeStatus!=='UNKNOWN')throw err('경사 검토 상태 오류');
   const nodes=(await c.query(`select x.id,x.promoted_node_id,n.position,n.service_area_id from campus_flow.candidates x join campus_flow.routing_nodes n on n.id=x.promoted_node_id and n.is_active and n.approved_at is not null and n.approved_by is not null where x.id=any($1::uuid[]) and x.status='APPROVED' and x.processing_job_id=$2 and n.campus_id=$3 and n.service_area_id=$4 for share of n`,[[uuid(p.fromCandidateId),uuid(p.toCandidateId)],v.processing_job_id,CAMPUS,v.service_area_id])).rows;
   if(nodes.length!==2)throw err('양쪽 원본 노드를 먼저 승인하십시오.',409);
   const m=new Map(nodes.map(n=>[n.id,n]));let a=m.get(p.fromCandidateId),b=m.get(p.toCandidateId),coords=p.coordinates;
   if(!a||!b||a.promoted_node_id===b.promoted_node_id)throw err('원본 노드 결속 오류',409);
   const geometry=JSON.stringify({type:'LineString',coordinates:coords});
   const check=(await c.query(`select st_dwithin(st_startpoint(g.geom)::geography,$2::geometry::geography,.2) and st_dwithin(st_endpoint(g.geom)::geography,$3::geometry::geography,.2) and st_coveredby(g.geom,a.boundary) and not exists(select 1 from campus_ops.current_construction_zones z where z.campus_id=a.campus_id and st_intersects(z.geometry,g.geom)) valid from (select st_setsrid(st_geomfromgeojson($1),4326) geom) g join campus_flow.service_areas a on a.id=$4 and a.is_active`,[geometry,a.position,b.position,v.service_area_id])).rows[0];
   if(!check?.valid)throw err('원본 선분의 끝점 또는 캠퍼스 경계 결속 불일치',409);
   if(direction==='REVERSE'){[a,b]=[b,a];coords=[...coords].reverse();if(slope!==null)slope=-slope;}
   await c.query('select pg_advisory_xact_lock(hashtext($1))',['survey-edge:'+p.sourceKey]);
   const dup=await c.query(`select 1 from campus_flow.routing_edges e where e.campus_id=$1 and e.is_active and e.scope='OUTDOOR' and st_equals(e.path_geometry,(select original_geometry from campus_flow.candidates where id=$2)) limit 1`,[CAMPUS,id]);if(dup.rowCount)throw err('이미 활성화된 동일 원본 구간이 있습니다.',409);
   await c.query('select campus_flow.record_candidate_decision($1,$2::campus_flow.candidate_status,$3,null,null,$4)',[id,decision,actor,reason]);
   const inserted=await c.query(`with g as(select st_setsrid(st_geomfromgeojson($1),4326) geom) insert into campus_flow.routing_edges(campus_id,from_node_id,to_node_id,scope,kind,direction,coordinate_space,path_geometry,source_path,distance_m,base_cost,slope_ratio,grade_quality,accessible,accessibility_status,has_stairs,source_kind,source_version,approved_at,approved_by) select $2,$3,$4,'OUTDOOR',$5::campus_flow.edge_kind,$6::campus_flow.direction_kind,'WGS84',geom,$7::jsonb,st_length(geom::geography),st_length(geom::geography),$8,$9,$10,$11,$5::campus_flow.edge_kind='STAIRS'::campus_flow.edge_kind,'MAP',$12,now(),$13 from g returning id`,[JSON.stringify({type:'LineString',coordinates:coords}),CAMPUS,a.promoted_node_id,b.promoted_node_id,p.kind,direction==='BIDIRECTIONAL'?'BIDIRECTIONAL':'FORWARD',JSON.stringify(coords),slope,gradeStatus,accessible,accessibility,v.evidence_sha256,actor]);
   promotedId=inserted.rows[0].id;await c.query('update campus_flow.candidates set promoted_edge_id=$2 where id=$1',[id,promotedId]);
  }else throw err('지원하지 않는 후보 유형');
  await c.query(`insert into campus_geo.campus_survey_approval_details(candidate_id,accessibility_status,elevation_status,elevation_m,grade_status,slope_ratio,direction,reviewer_id,reason) values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[id,accessibility,elevationStatus,elevationM,gradeStatus,slope,direction,actor,reason]);
  await audit(c,actor,'LOCAL_CAMPUS_SURVEY_APPROVE',id,{promotedId,elevationStatus,elevationM,gradeStatus,slopeRatio:slope,direction,accessibilityStatus:accessibility});
  return {id,decision,promotedId,elevationStatus,gradeStatus,slopeRatio:slope,accessibilityStatus:accessibility};
 });
}

export async function reviewCampusSurveyLandmark(pool,actor,body,authenticated=false){
 const imp=uuid(body.importId),source=String(body.sourceId||''),type=body.landmarkType,decision=body.decision,reason=String(body.reason||'').trim().slice(0,500);
 if(!/^\d+$/.test(source)||!['FOOTPRINT','POI'].includes(type)||!['APPROVED','REJECTED'].includes(decision)||!reason)throw err('시설/건물 검토 정보 오류');
 if(decision==='APPROVED'&&body.confirmObserved!==true)throw err('위치·명칭 및 건물/시설 관계를 확인하십시오.');
 return tx(pool,actor,authenticated,async c=>{
  const sourceImport=(await c.query('select id,service_area_id from campus_geo.campus_survey_imports where id=$1 and campus_id=$2',[imp,CAMPUS])).rows[0];if(!sourceImport)throw err('교내 조사 원천 없음',404);
  const approved=decision==='APPROVED';let result;
  if(type==='FOOTPRINT'){
   const f=await c.query('select 1 from campus_geo.campus_survey_footprints where import_id=$1 and source_way_id=$2',[imp,source]);if(!f.rowCount)throw err('건물 후보 없음',404);
   const building=approved?uuid(body.buildingId):null;
   if(approved){await c.query('select pg_advisory_xact_lock(hashtext($1))',['survey-building:'+building]);const b=await c.query('select 1 from campus_flow.buildings where id=$1 and campus_id=$2',[building,CAMPUS]);if(!b.rowCount)throw err('해당 캠퍼스 건물을 선택하십시오.',409);const duplicate=await c.query('select 1 from campus_geo.current_survey_footprint_reviews where building_id=$1 and (import_id,source_way_id)<>($2,$3)',[building,imp,source]);if(duplicate.rowCount)throw err('동일 건물에 다른 승인 윤곽이 있습니다. 기존 승인 검토 후 교체하십시오.',409);}
   result=(await c.query(`insert into campus_geo.campus_survey_footprint_reviews(import_id,source_way_id,decision,building_id,reviewer_id,reason) values($1,$2,$3,$4,$5,$6) returning *`,[imp,source,decision,building,actor,reason])).rows[0];
  }else{
   const poi=(await c.query('select * from campus_geo.campus_survey_pois where import_id=$1 and source_id=$2',[imp,source])).rows[0];if(!poi)throw err('시설 후보 없음',404);
   const label=approved?String(body.label||'').trim():null,kind=approved?body.poiKind:null,building=approved&&body.buildingId?uuid(body.buildingId):null,node=approved&&body.routingNodeId?uuid(body.routingNodeId):null;
   if(approved&&(!label||label.length>100||!['CAFE','BUILDING_ENTRY','CAMPUS_GATE','OTHER'].includes(kind)))throw err('확인한 시설 이름과 종류 필요');
   if(building&&!(await c.query('select 1 from campus_flow.buildings where id=$1 and campus_id=$2',[building,CAMPUS])).rowCount)throw err('해당 캠퍼스 건물만 연결 가능',409);
   if(node){if(body.confirmLink!==true)throw err('시설 실제 보행 접근 노드임을 확인하십시오.');
    const valid=await c.query(`select 1 from campus_flow.routing_nodes n where n.id=$1 and n.campus_id=$2 and n.service_area_id=$3 and n.scope='OUTDOOR' and n.is_active and n.approved_at is not null and n.approved_by is not null and st_dwithin(n.position::geography,$4::geometry::geography,25) and exists(select 1 from campus_flow.routing_edges e where e.is_active and e.approved_at is not null and e.scope='OUTDOOR' and (e.from_node_id=n.id or e.to_node_id=n.id))`,[node,CAMPUS,sourceImport.service_area_id,poi.position]);
    if(!valid.rowCount)throw err('시설 인근의 승인된 실제 연결 노드만 지정 가능',409);
   }
   result=(await c.query(`insert into campus_geo.campus_survey_poi_reviews(import_id,source_id,decision,label,poi_kind,building_id,routing_node_id,reviewer_id,reason) values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,[imp,source,decision,label,kind,building,node,actor,reason])).rows[0];
  }
  await audit(c,actor,'LOCAL_CAMPUS_SURVEY_LANDMARK_REVIEW',imp,{type,source,decision,reviewId:result.id});return result;
 });
}
