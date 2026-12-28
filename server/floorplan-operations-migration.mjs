const fail=(m,statusCode=409)=>Object.assign(Error(m),{statusCode});
const isUuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
const reviewKey=v=>typeof v==='string'&&/^[1-9]\d{0,18}$/.test(v);
// Registry rows are locked only after the old routing targets. Occupancy
// ingestion and normal operator actions obey this same lock ordering.
export async function operationsMigrationPreview(c,nodeIds,edgeIds,lock=false){
 const hardware=(await c.query(`select id,hardware_key,target_node_id,is_active,updated_at from campus_ops.hardware where target_node_id=any($1::uuid[]) order by id ${lock?'for update':''}`,[nodeIds])).rows;
 const cameras=(await c.query(`select m.camera_id,m.target_node_id,m.target_edge_id,m.updated_at,c.camera_key,c.name,c.is_active,c.updated_at camera_updated_at,md5(c.roi::text) roi_digest from campus_ops.camera_mappings m join campus_ops.cameras c on c.id=m.camera_id where m.target_node_id=any($1::uuid[]) or m.target_edge_id=any($2::uuid[]) order by m.camera_id ${lock?'for update of m for share of c':''}`,[nodeIds,edgeIds])).rows;
 // Review precedence is the original identity ordering, not the effective
 // timestamp. Retain the last started restriction even when expired if a
 // scheduled restriction exists: it can suppress older scheduled records.
 // Serialize timestamps as UTC strings with all six decimal places to avoid
 // JavaScript Date's loss of PostgreSQL microseconds on a migration.
 const reviewColumns="id,edge_id,review_kind,occupancy_event_id,restriction,value,to_char(effective_from at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') effective_from,to_char(effective_until at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') effective_until";
 const latest=(await c.query(`select distinct on(edge_id,review_kind) ${reviewColumns},(effective_until>now()) current from campus_ops.route_reviews where edge_id=any($1::uuid[]) and effective_from<=now() order by edge_id,review_kind,id desc`,[edgeIds])).rows;
 const future=(await c.query(`select ${reviewColumns},false current from campus_ops.route_reviews where edge_id=any($1::uuid[]) and effective_from>now() order by id`,[edgeIds])).rows;
 const futureRestrictions=future.filter(r=>r.review_kind==='RESTRICTION'),scheduledEdges=new Set(futureRestrictions.map(r=>r.edge_id));
 const restrictions=[...latest.filter(r=>r.review_kind==='RESTRICTION'&&(r.current||scheduledEdges.has(r.edge_id))).map(r=>({...r,windowStatus:r.current?'CURRENT':'SUPERSESSION_MARKER'})),...futureRestrictions.map(r=>({...r,windowStatus:'SCHEDULED'}))].sort((a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1);
 const legacy=(await c.query(`select edge_id,restriction_status::text,congestion_cost,dynamic_restriction_cost,effective_from,effective_until,source_observation_id,version,updated_at from campus_flow.route_edge_state where edge_id=any($1::uuid[]) order by edge_id ${lock?'for update':''}`,[edgeIds])).rows;
 return {hardware,cameras,latest,future,legacy,restrictions,congestion:latest.filter(r=>r.current&&r.review_kind==='CONGESTION')};
}
function exactSet(rows,prior,key,confirm,validate,label){
 if(!Array.isArray(rows)||rows.length!==prior.length||rows.length>512)throw fail(label+' 대응을 모두 지정하십시오.',400);
 const bound=new Map(prior.map(r=>[String(r[key]),r])),result=new Map();
 for(const x of rows){const id=x&&String(x[key]);if(!x||!validate(id)||!bound.has(id)||result.has(id)||x[confirm]!==true)throw fail(label+' 대응 중복 또는 확인 누락',400);result.set(id,bound.get(id));}
 return [...result.values()];
}
export function bindOperationsMigration(input,preview,confirmed){
 const has=preview.hardware.length+preview.cameras.length+preview.restrictions.length+preview.congestion.length;
 if(has&&confirmed!==true)throw fail('운영 장치·제한 상태·혼잡 관측 처리 방식을 별도로 확인하십시오.',400);
 const v=input??{};
 return {
  hardware:exactSet(v.hardware??[],preview.hardware,'id','confirmPhysical',isUuid,'장치'),
  cameras:exactSet(v.cameras??[],preview.cameras,'camera_id','confirmPhysical',isUuid,'카메라'),
  restrictions:exactSet(v.restrictions??[],preview.restrictions,'id','confirmPreserve',reviewKey,'통행 제한'),
  congestion:exactSet(v.congestion??[],preview.congestion,'id','confirmFreshObservation',reviewKey,'혼잡 관측')
 };
}
export async function applyOperationsMigration(c,actor,{mappings,nodeByOld,edgeByOld,reason}){
 const result={hardware:[],cameras:[],restrictions:[],congestion:[]};
 for(const h of mappings.hardware){const node=nodeByOld.get(h.target_node_id);if(!node)throw fail('장치의 실제 지도 연결 대응 누락');
  const row=(await c.query('update campus_ops.hardware set target_node_id=$2,updated_at=now() where id=$1 and target_node_id=$3 returning id,is_active',[h.id,node,h.target_node_id])).rows[0];
  if(!row||row.is_active!==h.is_active)throw fail('장치 매핑 상태 변경');
  result.hardware.push({hardwareId:h.id,oldTargetNodeId:h.target_node_id,newTargetNodeId:node,active:h.is_active});
 }
 for(const camera of mappings.cameras){const node=camera.target_node_id?nodeByOld.get(camera.target_node_id):null,edge=camera.target_edge_id?edgeByOld.get(camera.target_edge_id):null;
  if(Boolean(node)===Boolean(edge))throw fail('카메라의 실제 연결 대응 누락');
  const row=(await c.query(`update campus_ops.camera_mappings set target_node_id=$2,target_edge_id=$3,updated_at=now() where camera_id=$1 and target_node_id is not distinct from $4::uuid and target_edge_id is not distinct from $5::uuid returning camera_id`,[camera.camera_id,node,edge,camera.target_node_id,camera.target_edge_id])).rows[0];if(!row)throw fail('카메라 연결 상태 변경');
  result.cameras.push({cameraId:camera.camera_id,oldTargetNodeId:camera.target_node_id,newTargetNodeId:node,oldTargetEdgeId:camera.target_edge_id,newTargetEdgeId:edge,active:camera.is_active});
 }
 // The physical restriction follows the exact mapped edge. Never reset its
 // original time window, never revive an expired or superseded review.
 for(const r of [...mappings.restrictions].sort((a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1)){const edge=edgeByOld.get(r.edge_id);if(!edge)throw fail('제한된 연결의 대응 누락');
  const row=(await c.query(`insert into campus_ops.route_reviews(edge_id,review_kind,restriction,value,effective_from,effective_until,reviewer_id,reason) values($1,'RESTRICTION',$2,$3,$4,$5,$6,$7) returning id`,[edge,r.restriction,r.value,r.effective_from,r.effective_until,actor,('기존 물리 제한 이관 #'+r.id+' · '+reason).slice(0,500)])).rows[0];
  result.restrictions.push({oldReviewId:r.id,newReviewId:row.id,oldEdgeId:r.edge_id,newEdgeId:edge,restriction:r.restriction,value:r.value,windowStatus:r.windowStatus,effectiveFrom:r.effective_from,effectiveUntil:r.effective_until});
 }
 // Sensors' past observations remain bound to their original target. A
 // live congestion value cannot become a new observation on a new edge.
 for(const r of mappings.congestion){const edge=edgeByOld.get(r.edge_id);if(!edge)throw fail('혼잡 관측 대상 연결의 대응 누락');result.congestion.push({oldReviewId:r.id,oldEdgeId:r.edge_id,newEdgeId:edge,occupancyEventId:r.occupancy_event_id,disposition:'FRESH_OBSERVATION_REQUIRED',oldEffectiveUntil:r.effective_until});}
 return result;
}
