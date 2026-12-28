import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
const CAMPUS='10000000-0000-0000-0000-000000000001';
const GENERATOR='21000000-0000-0000-0000-000000000003';
const AUTO_GENERATOR='21000000-0000-0000-0000-000000000004';
const floorCatalog=JSON.parse(await readFile(new URL('../database/seed/dgu-seoul-building-floor-evidence.json',import.meta.url),'utf8'));
const error=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const id=value=>{if(typeof value!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))throw error('올바른 식별자 필요');return value;};
const number=(value,min,max)=>{if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)throw error('올바른 수치 범위 필요');return value;};
const label=(v,max=120)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw error('올바른 이름 입력 필요');return v.trim();};
const kinds=new Set(['WAYPOINT','INTERSECTION','TURN','ENTRANCE','ROOM_DOOR','STAIR','ELEVATOR','RAMP']);
const edgeKinds=new Set(['WALK','STAIRS','ELEVATOR','RAMP','ESCALATOR']);
export function imageInfo(buffer){
 if(buffer.length<24||buffer.length>8*1024*1024)throw error('평면도 파일은 8MiB 이하 PNG/JPEG 필요');
 if(buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&buffer.toString('ascii',12,16)==='IHDR'&&buffer.readUInt32BE(8)===13&&buffer.toString('ascii',buffer.length-8,buffer.length-4)==='IEND')return {media:'image/png',ext:'png',width:number(buffer.readUInt32BE(16),1,20000),height:number(buffer.readUInt32BE(20),1,20000)};
 if(buffer[0]===255&&buffer[1]===216&&buffer[buffer.length-2]===255&&buffer[buffer.length-1]===217){
  let i=2;while(i+4<buffer.length){if(buffer[i++]!==255)break;while(buffer[i]===255)i++;const marker=buffer[i++];if(marker===218||marker===217)break;const size=buffer.readUInt16BE(i);if(size<2||i+size>buffer.length)break;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&size>=8)return {media:'image/jpeg',ext:'jpg',width:number(buffer.readUInt16BE(i+5),1,20000),height:number(buffer.readUInt16BE(i+3),1,20000)};i+=size;}
 }
 throw error('PNG/JPEG 이미지 형식 또는 해상도 확인 실패');
}
function point(value,plan){if(!Array.isArray(value)||value.length!==2)throw error('픽셀 좌표 두 값 필요');return [number(value[0],0,plan.pixel_width),number(value[1],0,plan.pixel_height)];}
function distance(points){let result=0;for(let i=1;i<points.length;i++)result+=Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]);return result;}
async function audit(c,actor,action,target,idValue,details){await c.query(`insert into campus_flow.audit_events(actor_id,action,target_type,target_id,risk_level,approval_required,after_state,reason) values((select id from campus_flow.admin_principals where id=$1),$2,$3,$4,'HIGH',true,$5::jsonb,'Local explicit operator review')`,[actor,action,target,idValue,JSON.stringify(details)]);}
async function transaction(pool,work){const c=await pool.connect();try{await c.query('begin');const r=await work(c);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{c.release();}}
async function lockFloor(c,floorId){await c.query(`select pg_advisory_xact_lock(hashtext($1))`,[`campus-floor:${floorId}`]);}
async function planById(c,planId,lock=false){
 const plan=id(planId);
 if(lock){const hint=await c.query(`select floor_id from campus_flow.floor_plans where id=$1`,[plan]);if(!hint.rowCount)throw error('평면도를 찾을 수 없습니다.',404);await lockFloor(c,hint.rows[0].floor_id);}
 const r=await c.query(`select p.id,p.floor_id,coalesce(r.width,p.pixel_width) pixel_width,coalesce(r.height,p.pixel_height) pixel_height,r.id as reconstruction_id,p.version,p.is_current,f.building_id,b.campus_id from campus_flow.floor_plans p left join campus_geo.floor_reconstructions r on r.source_plan_id=p.id and r.is_active and r.status='APPROVED' join campus_flow.floors f on f.id=p.floor_id join campus_flow.buildings b on b.id=f.building_id where p.id=$1 and p.is_current and b.campus_id=$2 ${lock?'for update of p':''}`,[plan,CAMPUS]);if(!r.rowCount)throw error('현재 평면도 버전이 아닙니다.',409);return r.rows[0];
}
async function lockPlans(c,ids){const unique=[...new Set(ids.map(id))];const r=await c.query(`select id,floor_id from campus_flow.floor_plans where id=any($1::uuid[])`,[unique]);if(r.rowCount!==unique.length)throw error('평면도 원천 없음',409);for(const f of [...new Set(r.rows.map(v=>v.floor_id))].sort())await lockFloor(c,f);return Promise.all(unique.map(v=>planById(c,v,false)));}
async function activeScale(c,planId,reconstructionId=null){const r=await c.query(`select id,version,pixels_per_metre from campus_flow.spatial_scales where floor_plan_id=$1 and reconstruction_id is not distinct from $2::uuid and approved_at is not null and approved_by is not null order by version desc limit 1`,[planId,reconstructionId]);if(!r.rowCount)throw error('승인된 축척이 필요합니다.',409);return r.rows[0];}
async function approvedNode(c,nodeId){const r=await c.query(`select id,campus_id,scope::text,building_id,floor_id,kind::text,coordinate_space::text,floor_plan_id,source_position,st_x(position) as x,st_y(position) as y from campus_flow.routing_nodes where id=$1 and campus_id=$2 and is_active and approved_at is not null and approved_by is not null for share`,[id(nodeId),CAMPUS]);if(!r.rowCount)throw error('승인된 활성 노드가 필요합니다.',409);return r.rows[0];}
async function generator(c){await c.query(`insert into campus_flow.generator_versions(id,generator_key,version,algorithm,feature_schema,parameters) values($1,'INDOOR_MANUAL','INDOOR_MANUAL_V1','EXPLICIT_PIXEL_AND_ENDPOINT_REVIEW','{"coordinate":"FLOOR_IMAGE"}','{"promotion":"HUMAN_APPROVAL_REQUIRED"}') on conflict(generator_key,version) do nothing`,[GENERATOR]);}
async function candidate(c,actor,entity,payload,geometry){await generator(c);const result=await c.query(`insert into campus_flow.candidates(campus_id,entity_kind,generator_version_id,candidate_score,feature_set,original_geometry,original_payload) values($1,$2,$3,1,$4::jsonb,case when $5::jsonb is null then null else st_setsrid(st_geomfromgeojson($5::jsonb),0) end,$6::jsonb) returning id,status::text`,[CAMPUS,entity,GENERATOR,JSON.stringify({scope:payload.scope,method:'EXPLICIT_MANUAL_PROPOSAL'}),geometry?JSON.stringify(geometry):null,JSON.stringify(payload)]);await audit(c,actor,'LOCAL_INDOOR_PROPOSAL','candidate',result.rows[0].id,{scope:payload.scope,entity});return result.rows[0];}
export async function listIndoor(pool){const [buildings,floors,plans,scales,nodes,candidates,reconstructions,rooms]=await Promise.all([
 pool.query(`select id,code,name from campus_flow.buildings where campus_id=$1 order by name`,[CAMPUS]),
 pool.query(`select f.id,f.building_id,f.floor_number,f.floor_key,f.label from campus_flow.floors f join campus_flow.buildings b on b.id=f.building_id where b.campus_id=$1 order by f.floor_number`,[CAMPUS]),
 pool.query(`select p.id,p.floor_id,p.version,p.pixel_width,p.pixel_height,p.is_current from campus_flow.floor_plans p join campus_flow.floors f on f.id=p.floor_id join campus_flow.buildings b on b.id=f.building_id where b.campus_id=$1 order by p.version`,[CAMPUS]),
 pool.query(`select s.id,s.floor_plan_id,s.reconstruction_id,s.version,s.pixels_per_metre,s.approved_at from campus_flow.spatial_scales s join campus_flow.floor_plans p on p.id=s.floor_plan_id join campus_flow.floors f on f.id=p.floor_id join campus_flow.buildings b on b.id=f.building_id where b.campus_id=$1 order by s.version`,[CAMPUS]),
 pool.query(`select id,name,scope::text,kind::text,floor_id,floor_plan_id as plan_id,reconstruction_id,source_position->>'roomFeatureOrdinal' as room_feature_ordinal,st_x(position) as x,st_y(position) as y from campus_flow.routing_nodes where campus_id=$1 and is_active and approved_at is not null order by name,id`,[CAMPUS]),
 pool.query(`select id,entity_kind::text,status::text,original_payload,promoted_node_id,promoted_edge_id,created_at from campus_flow.candidates where campus_id=$1 and generator_version_id=any($2::uuid[]) order by created_at desc,id limit 2000`,[CAMPUS,[GENERATOR,AUTO_GENERATOR]]),pool.query(`select r.id,r.source_plan_id,r.version,r.status,r.width,r.height,r.quality,r.is_active,r.created_at,(select count(*)::int from campus_geo.reconstruction_nodes n where n.reconstruction_id=r.id) node_count,(select count(*)::int from campus_geo.reconstruction_edges e where e.reconstruction_id=r.id) edge_count from campus_geo.floor_reconstructions r order by r.created_at desc limit 500`),pool.query(`select f.reconstruction_id,f.ordinal,f.candidate_label,f.label_confidence,f.confidence,rv.label as reviewed_label,rv.door_node_id from campus_geo.floor_vector_features f left join campus_geo.current_room_reviews rv on rv.reconstruction_id=f.reconstruction_id and rv.feature_ordinal=f.ordinal where f.kind='ROOM_BOUNDARY' order by f.reconstruction_id,f.ordinal limit 10000`)]);return {buildings:buildings.rows,floors:floors.rows,plans:plans.rows,scales:scales.rows,nodes:nodes.rows,candidates:candidates.rows,reconstructions:reconstructions.rows,rooms:rooms.rows,floorCatalog:floorCatalog.records.map(r=>({buildingCode:r.buildingCode,floorCount:r.floorCount,verifiedFloors:r.verifiedFloors,floorRange:r.floorRange}))};}
export async function indoorCommand(pool,mediaRoot,actor,body,authenticated=false){
 id(actor);const action=body?.action;
 const verifyActor=async c=>{if(authenticated){const r=await c.query(`select id from campus_flow.admin_principals where id=$1 and is_active and role in ('APPROVER','SUPER_ADMIN') for share`,[actor]);if(!r.rowCount)throw error('현재 로컬 검토 권한 필요',403);}};
 if(action==='upload_plan'){
  if(typeof body.base64!=='string'||body.base64.length>12*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(body.base64))throw error('올바른 Base64 이미지 필요');
  const buffer=Buffer.from(body.base64,'base64'),info=imageInfo(buffer);const checksum=createHash('sha256').update(buffer).digest('hex');const objectKey=`${checksum}.${info.ext}`;
  await mkdir(mediaRoot,{recursive:true,mode:0o700});const realRoot=await realpath(mediaRoot);
  if(realRoot!==path.resolve(mediaRoot))throw error('로컬 미디어 경로 정합 실패',409);
  const filename=path.join(realRoot,objectKey);
  try{await writeFile(filename,buffer,{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;const actual=await realpath(filename);if(actual!==filename||createHash('sha256').update(await readFile(actual)).digest('hex')!==checksum)throw error('미디어 충돌',409);}
  return transaction(pool,async c=>{
   await verifyActor(c);const floorId=id(body.floorId);await lockFloor(c,floorId);const f=await c.query(`select f.id from campus_flow.floors f join campus_flow.buildings b on b.id=f.building_id where f.id=$1 and b.campus_id=$2 for update of f`,[floorId,CAMPUS]);if(!f.rowCount)throw error('층을 찾을 수 없습니다.',404);
   const existing=await c.query(`select 1 from campus_flow.routing_nodes where floor_id=$1 and is_active limit 1`,[floorId]);if(existing.rowCount)throw error('승인 노드가 있는 평면도는 재정합 검토 없이 교체할 수 없습니다.',409);
   const dup=await c.query(`select id,floor_id from campus_flow.floor_plans where checksum_sha256=$1`,[checksum]);if(dup.rows.some(v=>v.floor_id===floorId))throw error('동일 층에 이미 등록된 평면도입니다.',409);if(dup.rowCount&&body.confirmDuplicateSource!==true)throw error('다른 층에 동일 원본이 있습니다. 실제 동일 평면도인지 확인 후 재등록하십시오.',409);
   const next=await c.query(`select coalesce(max(version),0)+1 as version from campus_flow.floor_plans where floor_id=$1`,[floorId]);await c.query(`update campus_flow.floor_plans set is_current=false where floor_id=$1 and is_current`,[floorId]);
   const added=await c.query(`insert into campus_flow.floor_plans(floor_id,version,object_key,media_type,pixel_width,pixel_height,checksum_sha256,is_current,uploaded_by) values($1,$2,$3,$4,$5,$6,$7,true,$8) returning id,version,pixel_width,pixel_height`,[floorId,next.rows[0].version,objectKey,info.media,info.width,info.height,checksum,actor]);await audit(c,actor,'LOCAL_FLOOR_PLAN_REGISTER','floor_plan',added.rows[0].id,{floorId,checksum,version:added.rows[0].version});return added.rows[0];
  });
 }
 return transaction(pool,async c=>{
  await verifyActor(c);
  if(action==='create_floor'){
   const buildingId=id(body.buildingId);let floorNumber=body.floorNumber===null||body.floorNumber===undefined?null:number(body.floorNumber,-30,300);if(floorNumber!==null&&!Number.isInteger(floorNumber))throw error('층 번호 형식 오류');const floorKey=String(body.floorKey||(floorNumber===null?'':floorNumber<0?`B${-floorNumber}`:floorNumber)).trim().toUpperCase();if(!/^[A-Z0-9][A-Z0-9_-]{0,23}$/.test(floorKey))throw error('층 키를 직접 입력하십시오.(예: 3, B1, 3M, RF)');
   if(floorNumber===null&&/^(?:B)?[0-9]+$/.test(floorKey)){floorNumber=floorKey.startsWith('B')?-Number(floorKey.slice(1)):Number(floorKey);}
   const row=await c.query(`insert into campus_flow.floors(building_id,floor_number,floor_key,label) select id,$2,$3,$4 from campus_flow.buildings where id=$1 and campus_id=$5 returning id,floor_key`,[buildingId,floorNumber,floorKey,label(body.label||floorKey),CAMPUS]);if(!row.rowCount)throw error('건물을 찾을 수 없습니다.',404);
   await c.query(`insert into campus_geo.floor_catalog_evidence(building_id,floor_key,floor_label,verification_state,source_kind,source_ref) values($1,$2,$3,'OPERATOR_ATTESTED','MANUAL_SELECTION',$4)`,[buildingId,floorKey,label(body.label||floorKey),`LOCAL_FLOOR:${row.rows[0].id}`]);await audit(c,actor,'LOCAL_CREATE_FLOOR','floor',row.rows[0].id,{buildingId,floorNumber,floorKey});return row.rows[0];

  }
  if(action==='approve_scale'){
   const p=await planById(c,body.planId,true),a=point(body.a,p),b=point(body.b,p),metres=number(body.metres,.01,10000);const pixels=distance([a,b]);if(pixels<1)throw error('기준점 간 픽셀 거리 부족');
   const affected=await c.query(`select 1 from campus_flow.routing_edges e join campus_flow.routing_nodes n on n.id=e.from_node_id where n.floor_id=$1 and e.scope='INDOOR' and e.is_active limit 1`,[p.floor_id]);if(affected.rowCount)throw error('승인된 실내 엣지의 재계산 검토 전 축척 변경 불가',409);
   const next=await c.query(`select coalesce(max(version),0)+1 as version from campus_flow.spatial_scales where floor_plan_id=$1`,[p.id]);const scale=pixels/metres;
   const r=await c.query(`insert into campus_flow.spatial_scales(floor_plan_id,version,scale_source,pixels_per_metre,reference_measurement,confidence,approved_at,approved_by,reconstruction_id) values($1,$2,'MANUAL_TWO_POINTS',$3,$4::jsonb,1,now(),$5,$6) returning id,version,pixels_per_metre`,[p.id,next.rows[0].version,scale,JSON.stringify({a,b,metres,pixels}),actor,p.reconstruction_id]);await audit(c,actor,'LOCAL_SCALE_APPROVED','spatial_scale',r.rows[0].id,{planId:p.id,scale});return r.rows[0];
  }
  if(action==='propose_node'){
   const p=await planById(c,body.planId,true),xy=point(body.point,p),kind=String(body.kind||'WAYPOINT');if(!kinds.has(kind))throw error('노드 유형 오류');return candidate(c,actor,'NODE',{scope:'INDOOR',planId:p.id,reconstructionId:p.reconstruction_id,floorId:p.floor_id,buildingId:p.building_id,name:label(body.name),kind,point:xy},{type:'Point',coordinates:xy});
  }
  if(action==='propose_edge'||action==='propose_transfer'||action==='propose_vertical'){
   const a=await approvedNode(c,body.fromNodeId),b=await approvedNode(c,body.toNodeId);if(a.id===b.id)throw error('동일 노드 간 연결 불가');const direction=body.direction==='FORWARD'?'FORWARD':'BIDIRECTIONAL';
   if(action==='propose_transfer'){if(!['INDOOR','OUTDOOR'].includes(a.scope)||!['INDOOR','OUTDOOR'].includes(b.scope)||a.scope===b.scope)throw error('실내외 승인 노드만 연결 가능');const inner=a.scope==='INDOOR'?a:b;const p=await planById(c,inner.floor_plan_id,true);if(inner.floor_id!==p.floor_id)throw error('평면도 결속 불일치',409);return candidate(c,actor,'EDGE',{scope:'TRANSFER',from:a.id,to:b.id,planId:p.id,kind:'TRANSFER',direction,distanceM:number(body.distanceM,.01,1000),name:label(body.name||'실내외 출입구')},null);}
   if(action==='propose_vertical'){
    if(a.scope!=='INDOOR'||b.scope!=='INDOOR'||a.building_id!==b.building_id||a.floor_id===b.floor_id||a.coordinate_space!=='FLOOR_IMAGE'||b.coordinate_space!=='FLOOR_IMAGE')throw error('같은 건물의 다른 층 승인 노드 필요');
    const kind=body.kind;if(!['STAIRS','ELEVATOR','ESCALATOR'].includes(kind))throw error('층간 연결은 계단·엘리베이터·에스컬레이터만 지원');
    if((kind==='STAIRS'&&(a.kind!=='STAIR'||b.kind!=='STAIR'))||(kind==='ELEVATOR'&&(a.kind!=='ELEVATOR'||b.kind!=='ELEVATOR')))throw error('연결 유형과 두 노드의 유형이 일치해야 합니다.');
    await lockPlans(c,[a.floor_plan_id,b.floor_plan_id]);return candidate(c,actor,'EDGE',{scope:'INDOOR',vertical:true,from:a.id,to:b.id,planId:a.floor_plan_id,toPlanId:b.floor_plan_id,kind,direction,distanceM:number(body.distanceM,.01,1000)},null);
   }
   if(a.scope!=='INDOOR'||b.scope!=='INDOOR'||a.floor_id!==b.floor_id||a.coordinate_space!=='FLOOR_IMAGE'||b.coordinate_space!=='FLOOR_IMAGE'||a.floor_plan_id!==b.floor_plan_id)throw error('동일 현재 평면도 내 실내 노드만 연결 가능');
   const p=await planById(c,a.floor_plan_id,true),scale=await activeScale(c,p.id,p.reconstruction_id);const waypoints=body.waypoints||[];if(!Array.isArray(waypoints)||waypoints.length>100)throw error('경유점 최대 100개');const coordinates=[[a.x,a.y],...waypoints.map(v=>point(v,p)),[b.x,b.y]],kind=String(body.kind||'WALK');if(!edgeKinds.has(kind))throw error('엣지 유형 오류');const metres=distance(coordinates)/scale.pixels_per_metre;if(!Number.isFinite(metres)||metres<=0)throw error('유효한 경로 거리 필요');
   return candidate(c,actor,'EDGE',{scope:'INDOOR',from:a.id,to:b.id,planId:p.id,reconstructionId:p.reconstruction_id,scaleId:scale.id,kind,direction,distanceM:metres,coordinates},{type:'LineString',coordinates});
  }
  if(action==='review'){
   const candidateId=id(body.candidateId),decision=body.decision;if(!['APPROVED','REJECTED'].includes(decision))throw error('검토 결정을 확인하세요');
   const r=await c.query(`select id,entity_kind::text,status::text,original_payload from campus_flow.candidates where id=$1 and campus_id=$2 and generator_version_id=any($3::uuid[]) for update`,[candidateId,CAMPUS,[GENERATOR,AUTO_GENERATOR]]);const v=r.rows[0];if(!v||v.status!=='CANDIDATE')throw error('검토 대기 후보가 아닙니다.',409);const d={...v.original_payload};
   if(decision==='APPROVED'){
    const p=d.vertical?(await lockPlans(c,[d.planId,d.toPlanId]))[0]:await planById(c,d.planId,true);
    if(d.reconstructionId && p.reconstruction_id!==d.reconstructionId)throw error('재도면 검토 승인 및 현재 좌표 프레임이 필요합니다.',409);
    if(d.fromCandidateId && d.toCandidateId){const refs=await c.query(`select id,promoted_node_id from campus_flow.candidates where id=any($1::uuid[]) and status in('APPROVED','MODIFIED') and promoted_node_id is not null`,[[d.fromCandidateId,d.toCandidateId]]);if(refs.rowCount!==2)throw error('자동 엣지 양끝 노드 후보를 먼저 승인하십시오.',409);const map=new Map(refs.rows.map(v=>[v.id,v.promoted_node_id]));d.from=map.get(d.fromCandidateId);d.to=map.get(d.toCandidateId);}
    if(d.scope==='INDOOR'&&v.entity_kind==='EDGE'&&!d.vertical){const sc=await activeScale(c,p.id,p.reconstruction_id);if(d.scaleId&&sc.id!==d.scaleId)throw error('축척 버전이 변경되었습니다. 후보 다시 생성 필요.',409);if(!d.scaleId){d.scaleId=sc.id;d.distanceM=number(d.lengthPx,.001,10000000)/sc.pixels_per_metre;}}
    if(v.entity_kind==='EDGE'){const a=await approvedNode(c,d.from),b=await approvedNode(c,d.to);await c.query(`select pg_advisory_xact_lock(hashtext($1))`,[`campus-edge:${[a.id,b.id].sort().join(':')}`]);const dup=await c.query(`select 1 from campus_flow.routing_edges where is_active and ((from_node_id=$1 and to_node_id=$2) or (from_node_id=$2 and to_node_id=$1)) limit 1`,[a.id,b.id]);if(dup.rowCount)throw error('이미 승인된 연결입니다.',409);}
   }
   await c.query(`select campus_flow.record_candidate_decision($1,$2::campus_flow.candidate_status,$3,null,null,$4)`,[candidateId,decision,actor,String(body.reason||'로컬 확인').slice(0,500)]);
   let promotedId=null;
   if(decision==='APPROVED' && v.entity_kind==='NODE'){
    const r=await c.query(`insert into campus_flow.routing_nodes(campus_id,building_id,floor_id,code,name,scope,kind,coordinate_space,position,source_position,source_kind,source_version,approved_at,approved_by,floor_plan_id,reconstruction_id) select $1,$2,$3,$4,$5,'INDOOR',$6,'FLOOR_IMAGE',original_geometry,$7::jsonb,case when generator_version_id=$12 then 'FLOOR_PLAN'::campus_flow.source_kind else 'MANUAL'::campus_flow.source_kind end,case when generator_version_id=$12 then 'INDOOR_RECON_V1' else 'INDOOR_MANUAL_V1' end,now(),$8,$10,$11 from campus_flow.candidates where id=$9 returning id`,[CAMPUS,d.buildingId,d.floorId,`IN-${candidateId}`,d.name,d.kind,JSON.stringify({point:d.point,planId:d.planId,reconstructionId:d.reconstructionId??null,roomFeatureOrdinal:d.roomFeatureOrdinal??null}),actor,candidateId,d.planId,d.reconstructionId??null,AUTO_GENERATOR]);promotedId=r.rows[0].id;await c.query(`update campus_flow.candidates set promoted_node_id=$2 where id=$1`,[candidateId,promotedId]);
   }else if(decision==='APPROVED'){
    const a=await approvedNode(c,d.from),b=await approvedNode(c,d.to);const r=await c.query(`insert into campus_flow.routing_edges(campus_id,from_node_id,to_node_id,scope,kind,direction,coordinate_space,path_geometry,source_path,distance_m,base_cost,has_stairs,accessible,has_elevator,has_escalator,source_kind,source_version,approved_at,approved_by) select $1,$2,$3,$4,$5,$6,'FLOOR_IMAGE',original_geometry,$7::jsonb,$8,$8,$9,$10,$11,$12,case when generator_version_id=$15 then 'FLOOR_PLAN'::campus_flow.source_kind else 'MANUAL'::campus_flow.source_kind end,case when generator_version_id=$15 then 'INDOOR_RECON_V1' else 'INDOOR_MANUAL_V1' end,now(),$13 from campus_flow.candidates where id=$14 returning id`,[CAMPUS,a.id,b.id,d.scope,d.kind,d.direction,JSON.stringify(d.coordinates||[]),d.distanceM,d.kind==='STAIRS',!['STAIRS','ESCALATOR'].includes(d.kind),d.kind==='ELEVATOR',d.kind==='ESCALATOR',actor,candidateId,AUTO_GENERATOR]);promotedId=r.rows[0].id;await c.query(`update campus_flow.candidates set promoted_edge_id=$2 where id=$1`,[candidateId,promotedId]);
    if(d.scope==='TRANSFER'){const inner=a.scope==='INDOOR'?a:b,outer=a.scope==='OUTDOOR'?a:b;await c.query(`insert into campus_flow.entrances(building_id,floor_id,indoor_node_id,outdoor_node_id,kind,name) values($1,$2,$3,$4,'OUTDOOR_TRANSFER',$5)`,[inner.building_id,inner.floor_id,inner.id,outer.id,d.name]);}
   }
   await audit(c,actor,'LOCAL_INDOOR_REVIEW','candidate',candidateId,{decision,promotedId,reconstructionId:d.reconstructionId??null,scaleId:d.scaleId??null,distanceM:d.distanceM??null});return {candidateId,decision,promotedId};
  }
  throw error('지원하지 않는 실내 관리 명령');
 });
}
