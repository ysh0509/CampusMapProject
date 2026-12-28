import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {buildCampusOutdoorSurvey,validateStationApproaches} from './campus-outdoor-survey.mjs';
import {insertNormalizedNodeCandidates} from './outdoor-path-evidence.mjs';
const file=new URL('../database/seed/dgu-seoul-campus-outdoor-osm-evidence.json',import.meta.url);
const topoFile=new URL('../database/seed/dgu-seoul-topographic-elevation-evidence.json',import.meta.url);
const footprintsFile=new URL('../database/seed/dgu-seoul-campus-building-footprints-osm-evidence.json',import.meta.url);
const nativeFile=new URL('../database/seed/dgu-seoul-native-dem-evidence.json',import.meta.url);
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
 const optional=p=>readFile(p).catch(e=>{if(e.code==='ENOENT')return null;throw e;});const [bytes,topoBytes,footprintBytes,nativeBytes]=await Promise.all([readFile(file),optional(topoFile),optional(footprintsFile),optional(nativeFile)]);const hash=createHash('sha256').update(bytes).update(topoBytes??Buffer.alloc(0)).update(footprintBytes??Buffer.alloc(0)).update(nativeBytes??Buffer.alloc(0)).digest('hex'),evidence=JSON.parse(bytes),topography=topoBytes?JSON.parse(topoBytes):null,survey=buildCampusOutdoorSurvey(evidence,topography,footprintBytes?JSON.parse(footprintBytes):null,nativeBytes?JSON.parse(nativeBytes):null);
 const boundary=evidence.campusBoundary.geometry;if(!boundary||!['Polygon','MultiPolygon'].includes(boundary.type))throw err('교내 경계 원본 기하 검증이 필요합니다.',409);
 const rawPaths=survey.edges.map(e=>({id:e.id,coordinates:e.coordinates}));
 return tx(pool,actor,authenticated,async c=>{
  await c.query('select pg_advisory_xact_lock(hashtext($1))',['campus-outdoor-survey:'+hash]);
  const existing=(await c.query('select * from campus_geo.campus_survey_imports where campus_id=$1 and evidence_sha256=$2',[CAMPUS,hash])).rows[0];if(existing)return {...existing,duplicate:true};
  const scope=(await c.query(`insert into campus_flow.service_areas(campus_id,code,name,country_code,administrative_level,boundary,source_ref) select $1,$2,$3,'KR','CAMPUS_NAVIGATION_SCOPE',st_multi(st_setsrid(st_geomfromgeojson($4::jsonb),4326)), $5::jsonb where st_isvalid(st_setsrid(st_geomfromgeojson($4::jsonb),4326)) returning id`,[CAMPUS,'DGU-OSM-SURVEY-'+hash.slice(0,12),'동국대 캠퍼스 지도 검토 '+hash.slice(0,8),JSON.stringify(boundary),JSON.stringify({boundarySource:evidence.campusBoundary.sourceUrl,evidenceSha256:hash,notAdministrativeBoundary:true,reviewRequired:true})])).rows[0];if(!scope)throw err('캠퍼스 영역 원본 기하 오류',409);
  const source=(await c.query(`insert into campus_flow.map_sources(campus_id,provider,source_version,attribution,metadata) values($1,'OSM_CAMPUS_SURVEY',$2,$3,$4::jsonb) returning id`,[CAMPUS,hash,survey.attribution.attribution,JSON.stringify({license:survey.attribution,scope:'CAMPUS_ONLY_REVIEW_REQUIRED',boundary:evidence.campusBoundary.sourceUrl,elevationPolicy:evidence.elevationPolicy,topographicElevation:survey.topographicElevation,nativeDemSource:survey.nativeDemSource})])).rows[0];
  const paths=survey.edges.map(e=>({id:e.id,kind:e.kind,geometry:{type:'LineString',coordinates:e.coordinates},tags:{sourceWayId:e.sourceWayId,sourceVersion:e.sourceVersion,sourceUrl:e.sourceUrl,reviewStatus:e.reviewStatus,gradeStatus:e.gradeStatus}}));
  // Stored survey edges must be covered by exactly the surveyed campus scope.
  const count=(await c.query(`select count(*)::int n from jsonb_to_recordset($1::jsonb) as r(id text,geometry jsonb) join campus_flow.service_areas a on a.id=$2 where st_coveredby(st_setsrid(st_geomfromgeojson(r.geometry),4326),a.boundary)`,[JSON.stringify(paths),scope.id])).rows[0].n;
  if(count!==paths.length)throw err('캠퍼스 경계를 벗어난 후보가 있습니다.',409);
  await c.query(`insert into campus_flow.map_source_paths(map_source_id,external_id,path_kind,path_geometry,tags) select $1,r.id,r.kind,st_setsrid(st_geomfromgeojson(r.geometry),4326),r.tags from jsonb_to_recordset($2::jsonb) as r(id text,kind text,geometry jsonb,tags jsonb)`,[source.id,JSON.stringify(paths)]);
  for(const [id,key,algorithm] of [[NODE_GENERATOR,'CAMPUS_SURVEY_NODE','OSM_SHARED_SOURCE_NODE'],[EDGE_GENERATOR,'CAMPUS_SURVEY_SEGMENT','OSM_CONSECUTIVE_SOURCE_SEGMENT']])await c.query(`insert into campus_flow.generator_versions(id,generator_key,version,algorithm,feature_schema,parameters) values($1,$2,'CAMPUS_SURVEY_V1',$3,'{"coordinate":"WGS84"}','{"approval":"EXPLICIT_REVIEW_REQUIRED"}') on conflict(generator_key,version) do nothing`,[id,key,algorithm]);
  const job=(await c.query(`insert into campus_flow.processing_jobs(job_type,status,generator_version_id,input_version,input_payload,started_at) values('DGU_CAMPUS_SURVEY_STAGE','RUNNING',$1,'CAMPUS_SURVEY_V1',$2::jsonb,now()) returning id`,[NODE_GENERATOR,JSON.stringify({evidenceSha256:hash,serviceAreaId:scope.id,mapSourceId:source.id})])).rows[0];
  const byNode=new Map();for(const edge of survey.edges){for(const [node,idx] of [[edge.from,0],[edge.to,1]]){let list=byNode.get(node);if(!list)byNode.set(node,list=[]);list.push({pathId:edge.id,sourceIndex:idx,coordinates:edge.coordinates});}}
  const poisByNode=new Map();for(const p of survey.pois)if(p.attachedNetworkNodeId&&String(p.attachedNetworkNodeId)===String(p.sourceId))poisByNode.set(String(p.sourceId),p);
  const nodes=survey.nodes.map(n=>{const list=byNode.get(n.id)||[],poi=poisByNode.get(n.id),kind=poi&&(poi.type==='CAMPUS_GATE'||poi.type==='BUILDING_ENTRY_CANDIDATE')?'ENTRANCE':list.length>=3?'INTERSECTION':'WAYPOINT';return {key:'osm-node-'+n.id,coordinate:n.coordinate,score:.75,featureSet:{scope:'OUTDOOR',method:'OSM_SHARED_NODE'},payload:{scope:'OUTDOOR',method:'OSM_CAMPUS_SURVEY',sourceNodeId:n.id,kind,name:poi?.name||'교내 보행 노드 '+n.id,coordinate:n.coordinate,serviceAreaId:scope.id,evidenceSha256:hash,sourceElevationM:n.elevationM,estimatedElevationM:n.estimatedElevationM,coarseDemElevationM:n.coarseDemElevationM,topographicEstimateM:n.topographicEstimateM,topographicSupport:n.topographicSupport,nativeDemElevationM:n.nativeDemElevationM,nativePixelSpacingM:n.nativePixelSpacingM,nativeDemEligibility:n.nativeDemEligibility,elevationQuality:n.elevationQuality,sourcePaths:list.map(v=>({id:v.pathId,coordinates:v.coordinates})),pathRefs:list.map(v=>({pathId:v.pathId,sourceIndex:v.sourceIndex}))}};});
  const written=await insertNormalizedNodeCandidates(c,{campusId:CAMPUS,generatorId:NODE_GENERATOR,jobId:job.id,rawPaths,candidates:nodes,mapSourceId:source.id,algorithmVersion:'OSM_SHARED_SOURCE_NODE_V1'});
  const ids=new Map(survey.nodes.map((n,i)=>[n.id,written.candidateIds[i]]));
  const edgeRecords=survey.edges.map(e=>({id:randomUUID(),geometry:{type:'LineString',coordinates:e.coordinates},payload:{...e,scope:'OUTDOOR',method:'OSM_CAMPUS_SURVEY',serviceAreaId:scope.id,evidenceSha256:hash,fromCandidateId:ids.get(e.from),toCandidateId:ids.get(e.to),sourceKey:hash+':'+e.id}}));
  await c.query(`insert into campus_flow.candidates(id,campus_id,entity_kind,generator_version_id,processing_job_id,candidate_score,feature_set,original_geometry,original_payload) select r.id,$1,'EDGE',$2,$3,.65,'{"scope":"OUTDOOR","method":"OSM_CONSECUTIVE_SOURCE_SEGMENT"}',st_setsrid(st_geomfromgeojson(r.geometry),4326),r.payload from jsonb_to_recordset($4::jsonb) as r(id uuid,geometry jsonb,payload jsonb)`,[CAMPUS,EDGE_GENERATOR,job.id,JSON.stringify(edgeRecords)]);
  const imported=(await c.query(`insert into campus_geo.campus_survey_imports(campus_id,evidence_sha256,job_id,service_area_id,map_source_id,source_ref,node_count,edge_count,poi_count,footprint_count,created_by) values($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11) returning *`,[CAMPUS,hash,job.id,scope.id,source.id,JSON.stringify({license:survey.attribution,elevationPolicy:evidence.elevationPolicy,topographicElevation:survey.topographicElevation,nativeDemSource:survey.nativeDemSource}),nodes.length,edgeRecords.length,survey.pois.length,survey.buildingFootprints.length,actor])).rows[0];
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
 const [c,p,f,b]=await Promise.all([pool.query(`select id,entity_kind::text,status::text,original_payload-array['sourcePathManifest','pathRefs','fullPayloadHash','evidenceEncoding'] as original_payload,promoted_node_id,promoted_edge_id from campus_flow.candidates where processing_job_id=$1 or processing_job_id in(select job_id from campus_geo.campus_survey_supplementary_jobs where import_id=$2) order by entity_kind,id`,[r.job_id,r.id]),pool.query(`select p.source_id,p.poi_kind,p.name,st_asgeojson(p.position)::jsonb->'coordinates' as coordinate,p.shared_node_candidate_id,p.source_ref,v.label as reviewed_label,v.poi_kind as reviewed_kind,v.routing_node_id,v.building_id from campus_geo.campus_survey_pois p left join campus_geo.current_survey_poi_reviews v using(import_id,source_id) where p.import_id=$1 order by p.poi_kind,p.source_id`,[r.id]),pool.query(`select f.source_way_id,f.name,f.suggested_building_id,f.source_ref,rv.building_id as reviewed_building_id from campus_geo.campus_survey_footprints f left join campus_geo.current_survey_footprint_reviews rv using(import_id,source_way_id) where f.import_id=$1 order by f.source_way_id`,[r.id]),pool.query('select id,code,name from campus_flow.buildings where campus_id=$1 order by name',[CAMPUS])]);return {import:r,candidates:c.rows,pois:p.rows,footprints:f.rows,buildings:b.rows};
}
export {NODE_GENERATOR,EDGE_GENERATOR};

const ACCESS=new Set(['UNKNOWN','VERIFIED_ACCESSIBLE','VERIFIED_INACCESSIBLE']);
function finite(v,min,max,label){if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max)throw err(label+' 범위 오류');return v;}
async function reviewSurveyCandidateInTx(c,actor,body){
 const id=uuid(body.candidateId),decision=String(body.decision||'');
 if(!['APPROVED','REJECTED'].includes(decision))throw err('명시적인 후보 검토 결정 필요');
 if(decision==='APPROVED'&&body.confirmObserved!==true)throw err('실제 통행 및 위치 검토 확인 필요');
 const reason=String(body.reason||'').trim().slice(0,500);if(!reason)throw err('검토 근거를 입력하십시오.');
  const v=(await c.query(`select x.*,coalesce((x.original_payload->>'serviceAreaId')::uuid,i.service_area_id) service_area_id,i.service_area_id base_service_area_id,i.evidence_sha256,i.id import_id,i.job_id primary_job_id from campus_flow.candidates x left join campus_geo.campus_survey_supplementary_jobs sj on sj.job_id=x.processing_job_id join campus_geo.campus_survey_imports i on i.job_id=x.processing_job_id or i.id=sj.import_id where x.id=$1 and x.campus_id=$2 and x.generator_version_id=any($3::uuid[]) for update of x`,[id,CAMPUS,[NODE_GENERATOR,EDGE_GENERATOR]])).rows[0];if(!v||v.status!=='CANDIDATE')throw err('검토 대기 중인 캠퍼스 조사 후보가 아닙니다.',409);
  const p=v.original_payload;
  if(decision==='APPROVED'&&p.fieldClosureHold===true&&body.confirmConstructionOpen!==true)throw err('로터스관 공사 인접 접근 구간의 실제 통행 가능 여부를 별도로 확인하십시오.',409);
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
   else if(gradeStatus==='NATIVE_DEM_ESTIMATE'){if(p.nativeDemGradeRatio==null)throw err('검증된 원본 DEM 격자 경사 근거가 없습니다.',409);slope=finite(p.nativeDemGradeRatio,-2,2,'원본 DEM 추정 경사');}
   else if(gradeStatus==='TOPOGRAPHIC_TIN_ESTIMATE'){if(p.estimatedTopoGradeRatio==null||p.lengthM<20)throw err('이 구간은 수치지형도 보간 경사 적용 기준 미충족입니다.',409);slope=finite(p.estimatedTopoGradeRatio,-2,2,'지형도 추정 경사');}
   else if(gradeStatus==='OSM_TAG_REVIEWED'){if(p.slopeRatio==null)throw err('OSM에 수치 경사가 없습니다.',409);slope=finite(p.slopeRatio,-2,2,'원천 경사');}
   else if(gradeStatus==='MEASURED')slope=finite(body.slopeRatio,-2,2,'실측 경사');
   else if(gradeStatus!=='UNKNOWN')throw err('경사 검토 상태 오류');
   const nodes=(await c.query(`select x.id,x.promoted_node_id,n.position,n.service_area_id from campus_flow.candidates x join campus_flow.routing_nodes n on n.id=x.promoted_node_id and n.is_active and n.approved_at is not null and n.approved_by is not null where x.id=any($1::uuid[]) and x.status='APPROVED' and (x.processing_job_id=$2 or exists(select 1 from campus_geo.campus_survey_supplementary_jobs sj where sj.job_id=x.processing_job_id and sj.import_id=$5)) and n.campus_id=$3 and n.service_area_id=any($4::uuid[]) for share of n`,[[uuid(p.fromCandidateId),uuid(p.toCandidateId)],v.primary_job_id,CAMPUS,p.method==='OSM_ACCESS_APPROACH'?[v.base_service_area_id,v.service_area_id,p.linkedServiceAreaId].filter(Boolean):[v.service_area_id],v.import_id])).rows;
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
}
export async function reviewCampusSurveyCandidate(pool,actor,body,authenticated=false){
 return tx(pool,actor,authenticated,c=>reviewSurveyCandidateInTx(c,actor,body));
}

// Explicit same-source-way group only: an admin selects the exact segments,
// confirms all observations, and chooses direction. No campus-wide inferred
// approvals, no accessibility inference, and no partial transaction.
export async function reviewCampusSurveyBatch(pool,actor,body,authenticated=false){
 const imp=uuid(body.importId),ids=body.candidateIds;
 if(!Array.isArray(ids)||ids.length<1||ids.length>64||new Set(ids).size!==ids.length)throw err('1~64개의 서로 다른 실외 구간 후보를 선택하십시오.');
 ids.forEach(uuid);
 const direction=body.direction,gradePolicy=body.gradePolicy||'UNKNOWN',reason=String(body.reason||'').trim().slice(0,500);
 if(body.confirmObserved!==true||!reason||!['BIDIRECTIONAL','FORWARD','REVERSE'].includes(direction)||!['UNKNOWN','BEST_AVAILABLE_ESTIMATE'].includes(gradePolicy))throw err('선택 구간 전체의 통행·방향·검토 근거 확인 필요');
 return tx(pool,actor,authenticated,async c=>{
  await c.query('select pg_advisory_xact_lock(hashtext($1))',['survey-batch:'+imp]);
  const imported=(await c.query('select id,job_id from campus_geo.campus_survey_imports where id=$1 and campus_id=$2 for share',[imp,CAMPUS])).rows[0];if(!imported)throw err('교내 조사 원본 없음',404);
  const edges=(await c.query(`select id,status::text,original_payload from campus_flow.candidates where processing_job_id=$1 and campus_id=$2 and id=any($3::uuid[]) and entity_kind='EDGE' and generator_version_id=$4 order by id for update`,[imported.job_id,CAMPUS,ids,EDGE_GENERATOR])).rows;
  if(edges.length!==ids.length||edges.some(e=>e.status!=='CANDIDATE'||e.original_payload.method!=='OSM_CAMPUS_SURVEY'||!e.original_payload.sourceWayId)||new Set(edges.map(e=>String(e.original_payload.sourceWayId))).size!==1)throw err('같은 OSM 원본 길의 검토 대기 구간만 일괄 승인할 수 있습니다.',409);
  const nodeIds=[...new Set(edges.flatMap(e=>[uuid(e.original_payload.fromCandidateId),uuid(e.original_payload.toCandidateId)]))].sort();
  const endpoints=(await c.query(`select id,status::text,original_payload from campus_flow.candidates where processing_job_id=$1 and campus_id=$2 and id=any($3::uuid[]) and entity_kind='NODE' and generator_version_id=$4 order by id for update`,[imported.job_id,CAMPUS,nodeIds,NODE_GENERATOR])).rows;
  if(endpoints.length!==nodeIds.length||endpoints.some(n=>!['CANDIDATE','APPROVED'].includes(n.status)))throw err('끝점 후보가 누락되었거나 거절되었습니다.',409);
  const pending=endpoints.filter(n=>n.status==='CANDIDATE');if(pending.length&&body.confirmEndpoints!==true)throw err('함께 등록할 미승인 끝점 위치도 명시적으로 확인하십시오.',409);
  const batchId=randomUUID(),base={decision:'APPROVED',confirmObserved:true,reason,accessibilityStatus:'UNKNOWN'};
  const nodeResults=[],edgeResults=[];
  for(const n of pending)nodeResults.push(await reviewSurveyCandidateInTx(c,actor,{...base,candidateId:n.id,elevationStatus:'UNKNOWN'}));
  for(const e of edges){
   const p=e.original_payload;let gradeStatus='UNKNOWN';
   if(gradePolicy==='BEST_AVAILABLE_ESTIMATE'){if(p.nativeDemGradeRatio!=null)gradeStatus='NATIVE_DEM_ESTIMATE';else if(p.estimatedTopoGradeRatio!=null&&p.lengthM>=20)gradeStatus='TOPOGRAPHIC_TIN_ESTIMATE';else if(p.coarseDemGradeRatio!=null&&p.lengthM>=30)gradeStatus='COARSE_ESTIMATE';}
   edgeResults.push(await reviewSurveyCandidateInTx(c,actor,{...base,candidateId:e.id,direction,gradeStatus}));
  }
  await audit(c,actor,'LOCAL_CAMPUS_SURVEY_BATCH_APPROVE',batchId,{importId:imp,sourceWayId:edges[0].original_payload.sourceWayId,edgeIds:edges.map(e=>e.id),nodeIds:pending.map(n=>n.id),direction,gradePolicy,reason,accessibilityStatus:'UNKNOWN'});
  return {batchId,sourceWayId:edges[0].original_payload.sourceWayId,nodeResults,edgeResults};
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

async function importFor(c,id){const r=(await c.query('select * from campus_geo.campus_survey_imports where id=$1 and campus_id=$2',[uuid(id),CAMPUS])).rows[0];if(!r)throw err('기본 교내 조사 후보를 먼저 등록하십시오.',409);return r;}
async function newCorrectionJob(c,imp,key,kind,source,gen=NODE_GENERATOR){
 await c.query('select pg_advisory_xact_lock(hashtext($1))',['survey-correction:'+imp.id+':'+key]);
 const duplicate=(await c.query('select job_id from campus_geo.campus_survey_supplementary_jobs where import_id=$1 and correction_key=$2',[imp.id,key])).rows[0];
 if(duplicate)return {...duplicate,duplicate:true};
 const job=(await c.query(`insert into campus_flow.processing_jobs(job_type,status,generator_version_id,input_version,input_payload,started_at) values($1,'RUNNING',$2,'CAMPUS_SURVEY_CORRECTION_V1',$3::jsonb,now()) returning id`,['CAMPUS_SURVEY_'+kind,gen,JSON.stringify(source)])).rows[0];
 await c.query('insert into campus_geo.campus_survey_supplementary_jobs(job_id,import_id,correction_key,correction_kind,source_ref) values($1,$2,$3,$4,$5::jsonb)',[job.id,imp.id,key,kind,JSON.stringify(source)]);
 return {job_id:job.id,duplicate:false};
}
function position(p){if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||p[0]<126.98||p[0]>127.02||p[1]<37.54||p[1]>37.58)throw err('교내 조사 경위도 좌표 오류');return p;}
async function finishCorrection(c,actor,job,imp,meta){await c.query("update campus_flow.processing_jobs set status='SUCCEEDED',completed_at=now(),output_summary=$2::jsonb where id=$1",[job.job_id,JSON.stringify({...meta,publicActivation:false})]);await audit(c,actor,'LOCAL_CAMPUS_SURVEY_CORRECTION_STAGE',imp.id,{jobId:job.job_id,...meta,publicActivation:false});return {...meta,jobId:job.job_id};}
async function insertCorrectionCandidate(c,gen,kind,job,geometry,payload,score=.65){
 const result=await c.query(`insert into campus_flow.candidates(campus_id,entity_kind,generator_version_id,processing_job_id,candidate_score,feature_set,original_geometry,original_payload) values($1,$2,$3,$4,$5,'{"scope":"OUTDOOR","method":"EXPLICIT_SURVEY_CORRECTION"}',st_setsrid(st_geomfromgeojson($6::jsonb),4326),$7::jsonb) returning id`,[CAMPUS,kind,gen,job.job_id,score,JSON.stringify(geometry),JSON.stringify(payload)]);return result.rows[0].id;
}
export async function proposeCampusSurveyCorrection(pool,actor,body,authenticated=false){
 if(body.confirmObserved!==true)throw err('실제 위치 또는 통행 근거를 확인하십시오.');const reason=String(body.reason||'').trim().slice(0,500);if(!reason)throw err('현장 사진·지도 관찰 등 등록 근거 필요');
 return tx(pool,actor,authenticated,async c=>{
  const imp=await importFor(c,body.importId),request=body.requestId?uuid(body.requestId):randomUUID();
  if(body.action==='propose_manual_node'){
   const coordinate=position(body.coordinate),kind=String(body.kind||'WAYPOINT'),name=String(body.name||'').trim().slice(0,100);
   if(!['WAYPOINT','INTERSECTION','TURN','ENTRANCE','STAIR','RAMP','CROSSWALK'].includes(kind)||!name)throw err('노드 이름 또는 유형 오류');
   const covered=await c.query(`select 1 from campus_flow.service_areas where id=$1 and is_active and st_coveredby(st_setsrid(st_makepoint($2,$3),4326),boundary)`,[imp.service_area_id,...coordinate]);if(!covered.rowCount)throw err('교내 검토 경계 외부 노드는 별도 접근 범위 필요',409);
   const job=await newCorrectionJob(c,imp,'MANUAL_NODE:'+request,'MANUAL_NODE',{reason,coordinate});if(job.duplicate)return job;
   const id=await insertCorrectionCandidate(c,NODE_GENERATOR,'NODE',job,{type:'Point',coordinates:coordinate},{scope:'OUTDOOR',method:'FIELD_CORRECTION',sourceNodeId:'manual-'+request,kind,name,coordinate,serviceAreaId:imp.service_area_id,evidenceSha256:imp.evidence_sha256,sourceElevationM:null,estimatedElevationM:null,sourceRef:reason});
   return finishCorrection(c,actor,job,imp,{nodeCandidateId:id});
  }
  if(body.action==='propose_manual_edge'){
   const from=uuid(body.fromCandidateId),to=uuid(body.toCandidateId),kind=String(body.kind||'WALK');
   if(from===to||!['WALK','STAIRS','RAMP','CROSSWALK'].includes(kind))throw err('실제 이동 유형과 서로 다른 두 노드 필요');
   const nodes=(await c.query(`select id,original_payload,st_asgeojson(original_geometry)::jsonb->'coordinates' as coordinate from campus_flow.candidates x where x.id=any($1::uuid[]) and x.entity_kind='NODE' and x.status in('CANDIDATE','APPROVED') and (x.processing_job_id=$2 or exists(select 1 from campus_geo.campus_survey_supplementary_jobs j where j.job_id=x.processing_job_id and j.import_id=$3))`,[[from,to],imp.job_id,imp.id])).rows;
   if(nodes.length!==2)throw err('같은 조사 내 유효한 출발/도착 노드 후보 필요',409);
   const m=new Map(nodes.map(n=>[n.id,n])),a=m.get(from),b=m.get(to);
   if(a.original_payload.serviceAreaId!==imp.service_area_id||b.original_payload.serviceAreaId!==imp.service_area_id)throw err('외부 접근 범위 연결은 별도 검토 필요',409);
   if(body.waypoints!=null&&(!Array.isArray(body.waypoints)||body.waypoints.length>100))throw err('수동 경유점은 최대 100개');
   const coordinates=[a.coordinate,...(body.waypoints||[]).map(position),b.coordinate];
   const g={type:'LineString',coordinates},geo=JSON.stringify(g);
   const test=(await c.query(`select st_length(g.geom::geography) length,st_coveredby(g.geom,a.boundary) valid from (select st_setsrid(st_geomfromgeojson($1),4326) geom)g join campus_flow.service_areas a on a.id=$2 and a.is_active`,[geo,imp.service_area_id])).rows[0];
   if(!test?.valid||!(Number(test.length)>.05))throw err('수동 경유점이 캠퍼스 경계를 벗어났거나 거리 오류',409);
   const job=await newCorrectionJob(c,imp,'MANUAL_EDGE:'+request,'MANUAL_EDGE',{reason,from,to},EDGE_GENERATOR);if(job.duplicate)return job;
   const id=await insertCorrectionCandidate(c,EDGE_GENERATOR,'EDGE',job,g,{id:'manual-edge-'+request,scope:'OUTDOOR',method:'FIELD_CORRECTION',kind,serviceAreaId:imp.service_area_id,evidenceSha256:imp.evidence_sha256,fromCandidateId:from,toCandidateId:to,coordinates,lengthM:Number(test.length),slopeRatio:null,coarseDemGradeRatio:null,estimatedTopoGradeRatio:null,sourceKey:'manual:'+request,sourceRef:reason});
   return finishCorrection(c,actor,job,imp,{edgeCandidateId:id});
  }
  throw err('지원하지 않는 현장 경로 수정 명령');
 });
}
export async function stageKnownAccessApproach(pool,actor,body,authenticated=false){
 if(body.confirmSourceEvidence!==true)throw err('원천 접근로 후보와 실제 출입문 미확정 상태를 확인하십시오.');
 const bytes=await readFile(file),topoBytes=await readFile(topoFile).catch(()=>null),survey=buildCampusOutdoorSurvey(JSON.parse(bytes),topoBytes?JSON.parse(topoBytes):null),approach=survey.accessApproaches.find(a=>a.id===body.approachId);
 if(!approach)throw err('검증 원천의 알려진 접근로 후보 없음',404);
 return tx(pool,actor,authenticated,async c=>{
  const imp=await importFor(c,body.importId),job=await newCorrectionJob(c,imp,'ACCESS_APPROACH:'+approach.id,'ACCESS_APPROACH',{approach,restriction:'lower entrance itself NOT verified'});if(job.duplicate)return job;
  const from=(await c.query(`select id from campus_flow.candidates where processing_job_id=$1 and entity_kind='NODE' and original_payload->>'sourceNodeId'=$2`,[imp.job_id,approach.from])).rows[0];if(!from)throw err('교내 원본 공유 노드 후보 없음',409);
  const line=JSON.stringify({type:'LineString',coordinates:approach.coordinates});
  // Buffer defines only the approved review scope around the exact open
  // source footway. It is NOT an extension of the campus boundary or a
  // claim that all buffered area is physically walkable.
  const scope=(await c.query(`insert into campus_flow.service_areas(campus_id,code,name,country_code,administrative_level,boundary,source_ref) select $1,$2,$3,'KR','CAMPUS_ACCESS_APPROACH_SCOPE',st_multi(st_buffer(st_setsrid(st_geomfromgeojson($4),4326)::geography,3)::geometry),$5::jsonb returning id`,[CAMPUS,'DGU-APPROACH-'+imp.id.slice(0,8),approach.label+' '+imp.id.slice(0,8),line,JSON.stringify({sourceWayId:approach.sourceWayId,sourceUrl:approach.sourceUrl,notCampusBoundary:true,doorUnverified:true})])).rows[0];
  const outside=await insertCorrectionCandidate(c,NODE_GENERATOR,'NODE',job,{type:'Point',coordinates:approach.coordinates[1]},{scope:'OUTDOOR',method:'OSM_ACCESS_APPROACH',kind:'WAYPOINT',name:'필동로1길 하부 접근 노드 후보',sourceNodeId:approach.to,coordinate:approach.coordinates[1],serviceAreaId:scope.id,evidenceSha256:imp.evidence_sha256,sourceElevationM:null,estimatedElevationM:approach.outsideElevationM,elevationQuality:'ESTIMATED_REVIEW_REQUIRED',sourceUrl:approach.sourceUrl});
  const edge=await insertCorrectionCandidate(c,EDGE_GENERATOR,'EDGE',job,{type:'LineString',coordinates:approach.coordinates},{...approach,scope:'OUTDOOR',method:'OSM_ACCESS_APPROACH',kind:'WALK',serviceAreaId:scope.id,baseServiceAreaId:imp.service_area_id,evidenceSha256:imp.evidence_sha256,fromCandidateId:from.id,toCandidateId:outside,sourceKey:'approach:'+imp.evidence_sha256+':'+approach.id,slopeRatio:null,coarseDemGradeRatio:null,estimatedTopoGradeRatio:null,doorLocationUnverified:true});
  return finishCorrection(c,actor,job,imp,{nodeCandidateId:outside,edgeCandidateId:edge,approachScopeId:scope.id,doorLocationUnverified:true});
 });
}

// External station approach evidence is staged independently of the campus
// boundary. Never fabricate a station-door connector or use polygon borders.
export async function stageStationAccessApproach(pool,actor,body,authenticated=false){
 if(body.confirmSourceEvidence!==true)throw err('역 출입구와 원본 보행로 사이 미확정 구간 및 공사 검토 조건을 확인하십시오.');
 let bytes=await readFile(new URL('../database/seed/dgu-seoul-station-approach-evidence.json',import.meta.url)),route=validateStationApproaches(JSON.parse(bytes)).find(r=>r.id===body.approachId);
 if(!route){bytes=await readFile(new URL('../database/seed/dgu-seoul-station-approach-extension-evidence.json',import.meta.url));route=validateStationApproaches(JSON.parse(bytes)).find(r=>r.id===body.approachId);}const hash=createHash('sha256').update(bytes).digest('hex');if(!route)throw err('역 접근 원본 후보 없음',404);
 return tx(pool,actor,authenticated,async c=>{
  const imp=await importFor(c,body.importId),job=await newCorrectionJob(c,imp,'STATION_APPROACH:'+route.id+':'+hash,'ACCESS_APPROACH',{route,sourceSha256:hash,publicActivation:false});if(job.duplicate)return job;
  const base=route.sharedApproachId?(await c.query(`select x.id,st_asgeojson(x.original_geometry)::jsonb->'coordinates' as coordinate,(x.original_payload->>'serviceAreaId')::uuid linked_service_area_id from campus_flow.candidates x join campus_geo.campus_survey_supplementary_jobs j on j.job_id=x.processing_job_id and j.import_id=$1 where x.entity_kind='NODE' and x.original_payload->>'sourceNodeId'=$2 and x.original_payload->>'stationApproachId'=$3 and x.status in('CANDIDATE','APPROVED')`,[imp.id,route.campusAnchorId,route.sharedApproachId])).rows:(await c.query(`select id,st_asgeojson(original_geometry)::jsonb->'coordinates' as coordinate from campus_flow.candidates where processing_job_id=$1 and entity_kind='NODE' and original_payload->>'sourceNodeId'=$2 and status in('CANDIDATE','APPROVED')`,[imp.job_id,route.campusAnchorId])).rows;
  if(base.length!==1||JSON.stringify(base[0].coordinate)!==JSON.stringify(route.nodes.at(-1).coordinate))throw err('교내 원본 공유 노드와 역 접근 좌표 불일치',409);
  const geom=JSON.stringify({type:'LineString',coordinates:route.nodes.map(n=>position(n.coordinate))});
  const scope=(await c.query(`insert into campus_flow.service_areas(campus_id,code,name,country_code,administrative_level,boundary,source_ref) select $1,$2,$3,'KR','CAMPUS_ACCESS_APPROACH_SCOPE',st_multi(st_buffer(st_setsrid(st_geomfromgeojson($4),4326)::geography,3)::geometry),$5::jsonb returning id`,[CAMPUS,'DGU-STATION-'+route.id+'-'+hash.slice(0,8)+'-'+imp.id.slice(0,8),route.label+' '+imp.id.slice(0,8),geom,JSON.stringify({sourceSha256:hash,stationExit:route.stationExit,notCampusBoundary:true,exitGapM:route.unconnectedExitGapM,fieldClosureHold:route.fieldClosureHold})])).rows[0];
  const nodeBySource=new Map([[route.campusAnchorId,base[0].id]]),nodeIds=[],edgeIds=[];
  for(const n of route.nodes.slice(0,-1)){
   if((await c.query(`select 1 from campus_flow.candidates where entity_kind='NODE' and original_payload->>'sourceNodeId'=$1 and (processing_job_id=$2 or processing_job_id in(select job_id from campus_geo.campus_survey_supplementary_jobs where import_id=$3)) limit 1`,[n.id,imp.job_id,imp.id])).rowCount)throw err('기존 원본 노드가 있습니다. 별도 재정합 필요.',409);
   const id=await insertCorrectionCandidate(c,NODE_GENERATOR,'NODE',job,{type:'Point',coordinates:n.coordinate},{scope:'OUTDOOR',method:'OSM_ACCESS_APPROACH',kind:'WAYPOINT',name:n.id===route.startNodeId?route.label+(route.stationExitBinding==='EXACT_OSM_SHARED_NODE'?' (원천 노드 일치, 현장 미확인)':' (출구 연결 미확인)'):'역 접근 원본 노드 '+n.id,sourceNodeId:n.id,coordinate:n.coordinate,serviceAreaId:scope.id,stationApproachId:route.id,stationExitGapM:route.unconnectedExitGapM,fieldClosureHold:route.fieldClosureHold,evidenceSha256:imp.evidence_sha256,stationSourceSha256:hash,sourceElevationM:null,estimatedElevationM:null,sourceUrl:'https://www.openstreetmap.org/node/'+n.id});nodeBySource.set(n.id,id);nodeIds.push(id);
  }
  for(const e of route.edges){const id=await insertCorrectionCandidate(c,EDGE_GENERATOR,'EDGE',job,{type:'LineString',coordinates:e.coordinates},{...e,scope:'OUTDOOR',method:'OSM_ACCESS_APPROACH',serviceAreaId:scope.id,baseServiceAreaId:imp.service_area_id,evidenceSha256:imp.evidence_sha256,stationSourceSha256:hash,stationApproachId:route.id,linkedServiceAreaId:base[0].linked_service_area_id??null,fieldClosureHold:route.fieldClosureHold,fromCandidateId:nodeBySource.get(e.from),toCandidateId:nodeBySource.get(e.to),sourceKey:'station:'+hash+':'+e.id,slopeRatio:null,coarseDemGradeRatio:null,estimatedTopoGradeRatio:null,doorLocationUnverified:true});edgeIds.push(id);}
  return finishCorrection(c,actor,job,imp,{stationApproachId:route.id,sharedApproachId:route.sharedApproachId??null,stationExitBinding:route.stationExitBinding??'GAP_UNVERIFIED',nodeCandidateIds:nodeIds,edgeCandidateIds:edgeIds,approachScopeId:scope.id,doorLocationUnverified:true,unconnectedExitGapM:route.unconnectedExitGapM,fieldClosureHold:route.fieldClosureHold});
 });
}
