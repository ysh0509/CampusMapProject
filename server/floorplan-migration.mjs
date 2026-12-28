import {createHash} from 'node:crypto';
import {reviewIndoorCandidateInTransaction} from './local-indoor.mjs';
const CAMPUS='10000000-0000-0000-0000-000000000001',GEN='21000000-0000-0000-0000-000000000004';
const fail=(m,s=409)=>Object.assign(Error(m),{statusCode:s});
const uid=v=>typeof v==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export async function migrationPreview(c,r,lock=false){
 const nodes=(await c.query(`select id,name,kind::text,coordinate_space::text,st_asgeojson(position)::jsonb->'coordinates' point,space_id,room_feature_ordinal,elevation_m,accessible,accessibility_status,floor_plan_id,reconstruction_id,approved_at from campus_flow.routing_nodes where floor_id=$1 and is_active order by id ${lock?'for update':''}`,[r.floor_id])).rows;
 const nodeIds=nodes.map(n=>n.id);
 const edges=(await c.query(`select e.id,e.from_node_id,e.to_node_id,e.scope::text,e.kind::text,e.direction::text,e.coordinate_space::text,st_asgeojson(e.path_geometry)::jsonb->'coordinates' points,e.distance_m,e.base_cost,e.slope_ratio,e.walkable,e.accessible,e.accessibility_status,e.shared_structure_link_id,e.approved_at from campus_flow.routing_edges e where e.is_active and (e.from_node_id=any($1::uuid[]) or e.to_node_id=any($1::uuid[])) order by e.id ${lock?'for update':''}`,[nodeIds])).rows;
 const edgeIds=edges.map(e=>e.id);
 const candidates=(await c.query(`select id,entity_kind::text,status::text,original_payload from campus_flow.candidates where campus_id=$1 and generator_version_id=$2 and original_payload->>'reconstructionId'=$3 and original_payload->>'planId'=$4 order by id ${lock?'for update':''}`,[CAMPUS,GEN,r.reviewed_reconstruction_id,r.draft_plan_id])).rows;
 const dep=(await c.query(`select
  (select count(*)::int from campus_flow.entrances where is_active and (indoor_node_id=any($1::uuid[]) or outdoor_node_id=any($1::uuid[]))) entrances,
  (select count(*)::int from campus_geo.current_room_reviews a join campus_geo.floor_reconstructions q on q.id=a.reconstruction_id where q.source_plan_id=$3 and q.is_active) room_labels,
  (select count(*)::int from campus_geo.current_facility_reviews a join campus_geo.floor_reconstructions q on q.id=a.reconstruction_id where q.source_plan_id=$3 and q.is_active) facilities,
  (select count(*)::int from campus_geo.walkable_areas a join campus_geo.floor_reconstructions q on q.id=a.reconstruction_id join campus_geo.current_walkable_area_reviews v on v.area_id=a.id and v.state='OPEN' where q.source_plan_id=$3 and q.is_active) walkable_areas,
  (select count(*)::int from campus_ops.camera_mappings where target_node_id=any($1::uuid[]) or target_edge_id=any($2::uuid[])) camera_mappings,
  (select count(*)::int from campus_ops.hardware where target_node_id=any($1::uuid[]) and is_active) hardware_mappings,
  (select count(*)::int from campus_ops.current_route_reviews where edge_id=any($2::uuid[])) route_reviews,
  (select count(*)::int from campus_flow.route_edge_state where edge_id=any($2::uuid[])) legacy_route_state`,[nodeIds,edgeIds,r.prior_plan_id])).rows[0];
 dep.external_edges=edges.filter(e=>e.scope!=='INDOOR'||!nodeIds.includes(e.from_node_id)||!nodeIds.includes(e.to_node_id)||e.shared_structure_link_id!==null).length;
 dep.unsupported_nodes=nodes.filter(n=>n.coordinate_space!=='FLOOR_IMAGE'||n.floor_plan_id!==r.prior_plan_id||n.space_id!==null||n.room_feature_ordinal!==null||n.elevation_m!==null||!n.accessible||n.accessibility_status!=='UNKNOWN').length;
 dep.unsupported_edges=edges.filter(e=>e.coordinate_space!=='FLOOR_IMAGE'||!e.walkable||!e.accessible||e.accessibility_status!=='UNKNOWN'||e.slope_ratio!==null||e.kind!=='WALK'||Math.abs(e.base_cost-e.distance_m)>1e-6).length;
 if(nodes.length>512||edges.length>2048)dep.migration_capacity=1;
 const blockers=Object.entries(dep).filter(([,v])=>v>0).map(([key,count])=>({key,count}));
 const token=digest({prior:r.prior_plan_id,draft:r.draft_plan_id,reviewed:r.reviewed_reconstruction_id,nodes,edges,candidates,dep});
 const slim=c=>{const p=c.original_payload;return {id:c.id,entity_kind:c.entity_kind,status:c.status,original_payload:{name:p.name,kind:p.kind,point:p.point,localKey:p.localKey,fromCandidateId:p.fromCandidateId,toCandidateId:p.toCandidateId,direction:p.direction,lengthPx:p.lengthPx}};};
 return {nodes,edges,draftNodes:candidates.filter(c=>c.entity_kind==='NODE'&&c.status==='CANDIDATE').map(slim),draftEdges:candidates.filter(c=>c.entity_kind==='EDGE'&&c.status==='CANDIDATE').map(slim),blockers,graphToken:token};
}
export async function getFloorMigrationPreview(pool,replacementId){
 if(!uid(replacementId))throw fail('교체 초안 ID 오류',400);
 const r=(await pool.query(`select v.* from campus_geo.floor_plan_replacements v join campus_flow.floors f on f.id=v.floor_id join campus_flow.buildings b on b.id=f.building_id and b.campus_id=$2 where v.id=$1 and v.state='REVIEWED'`,[replacementId,CAMPUS])).rows[0];if(!r)throw fail('검토된 교체 초안 없음',404);
 return migrationPreview(pool,r);
}
function bindMappings(values,prior,candidates,kind){
 if(!Array.isArray(values)||values.length!==prior.length||values.length>(kind==='node'?512:2048))throw fail('모든 기존 '+kind+'에 일대일 새 후보 대응을 지정하십시오.',400);
 const olds=new Map(prior.map(n=>[n.id,n])),news=new Map(candidates.map(c=>[c.id,c])),mapped=new Map(),used=new Set();
 for(const m of values){if(!m||!uid(m.oldId)||!uid(m.candidateId)||mapped.has(m.oldId)||used.has(m.candidateId)||!olds.has(m.oldId)||!news.has(m.candidateId))throw fail('중복되거나 원본/새 후보에 속하지 않는 대응이 있습니다.',400);mapped.set(m.oldId,{old:olds.get(m.oldId),candidate:news.get(m.candidateId)});used.add(m.candidateId);}
 return mapped;
}
function getScale(body,rec){
 const v=body.scale,valid=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&p[0]>=0&&p[1]>=0&&p[0]<=rec.width&&p[1]<=rec.height;
 if(!v||!valid(v.a)||!valid(v.b)||typeof v.metres!=='number'||!Number.isFinite(v.metres)||v.metres<.01||v.metres>10000)throw fail('새 좌표 프레임의 실측 두 기준점과 거리 필요',400);
 const pixels=Math.hypot(v.a[0]-v.b[0],v.a[1]-v.b[1]);if(pixels<1)throw fail('새 좌표 축척 기준점 간격 부족',400);
 return {...v,pixelsPerMetre:pixels/v.metres};
}
export async function activateMappedFloor(c,actor,r,body,reason){
 if(body.confirmMapping!==true||body.confirmMeasuredScale!==true)throw fail('모든 기존 물리 노드·연결 대응과 실측 축척을 별도로 확인하십시오.',400);
 await c.query('select id from campus_geo.floor_reconstructions where source_plan_id=$1 and is_active for update',[r.prior_plan_id]);
 const preview=await migrationPreview(c,r,true);
 if(!preview.nodes.length||preview.blockers.length)throw fail('외부 연결 또는 별도 승인 의존성이 있습니다. 해당 전환 검토를 완료해야 합니다.');
 if(preview.graphToken!==body.graphToken)throw fail('기존 지도 또는 초안 후보가 변경되었습니다. 대응표를 새로 확인하십시오.');
 const nodes=bindMappings(body.nodeMappings,preview.nodes,preview.draftNodes,'node'),edges=bindMappings(body.edgeMappings,preview.edges,preview.draftEdges,'edge');
 for(const {old,candidate} of nodes.values())if(old.kind!==candidate.original_payload.kind)throw fail('노드 유형이 변경되는 대응은 별도 검토가 필요합니다.');
 for(const {old,candidate} of edges.values()){
  const p=candidate.original_payload,a=nodes.get(old.from_node_id)?.candidate.id,b=nodes.get(old.to_node_id)?.candidate.id;
  if(old.kind!==p.kind||old.direction!==p.direction||!a||!b||!((p.fromCandidateId===a&&p.toCandidateId===b)||(old.direction==='BIDIRECTIONAL'&&p.fromCandidateId===b&&p.toCandidateId===a)))throw fail('기존 통행 엣지의 끝점·종류·방향을 보존하지 않는 대응입니다.');
 }
 const rec=(await c.query(`select id,width,height from campus_geo.floor_reconstructions where id=$1 and source_plan_id=$2 and status='APPROVED' and not is_active for update`,[r.reviewed_reconstruction_id,r.draft_plan_id])).rows[0];if(!rec)throw fail('확인된 교체 재도면 없음');
 const scale=getScale(body,rec);
 // Old and new graphs switch in one transaction. No intermediate public
 // snapshot is visible. Existing UUIDs and approvals remain historical.
 await c.query('update campus_flow.routing_edges set is_active=false where id=any($1::uuid[]) and is_active',[preview.edges.map(e=>e.id)]);
 await c.query('update campus_flow.routing_nodes set is_active=false where id=any($1::uuid[]) and is_active',[preview.nodes.map(n=>n.id)]);
 await c.query('update campus_geo.floor_reconstructions set is_active=false where source_plan_id=$1 and is_active',[r.prior_plan_id]);
 await c.query('update campus_flow.floor_plans set is_current=false where id=$1 and is_current',[r.prior_plan_id]);
 await c.query('update campus_flow.floor_plans set is_current=true where id=$1 and not is_current',[r.draft_plan_id]);
 await c.query("update campus_geo.floor_reconstructions set is_active=true where id=$1 and status='APPROVED'",[rec.id]);
 const scaleId=(await c.query(`insert into campus_flow.spatial_scales(floor_plan_id,version,scale_source,pixels_per_metre,reference_measurement,confidence,approved_at,approved_by,reconstruction_id) values($1,(select coalesce(max(version),0)+1 from campus_flow.spatial_scales where floor_plan_id=$1),'MANUAL_TWO_POINTS',$2,$3::jsonb,1,now(),$4,$5) returning id`,[r.draft_plan_id,scale.pixelsPerMetre,JSON.stringify({a:scale.a,b:scale.b,metres:scale.metres,migrationId:r.id}),actor,rec.id])).rows[0].id;
 const nodeMappings=[],edgeMappings=[];
 for(const {old,candidate} of nodes.values()){const p=await reviewIndoorCandidateInTransaction(c,actor,{candidateId:candidate.id,decision:'APPROVED',reason},old.name?{mappedNodeLabel:old.name}:{});nodeMappings.push({oldId:old.id,candidateId:candidate.id,newId:p.promotedId});}
 for(const {old,candidate} of edges.values()){const p=await reviewIndoorCandidateInTransaction(c,actor,{candidateId:candidate.id,decision:'APPROVED',reason});edgeMappings.push({oldId:old.id,candidateId:candidate.id,newId:p.promotedId});}
 const migration=(await c.query(`insert into campus_geo.floor_replacement_migrations(replacement_id,source_graph_sha256,scale_id,node_mappings,edge_mappings,reviewer_id,reason) values($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7) returning id`,[r.id,preview.graphToken,scaleId,JSON.stringify(nodeMappings),JSON.stringify(edgeMappings),actor,reason])).rows[0];
 await c.query(`update campus_geo.floor_plan_replacements set state='ACTIVATED',resolved_by=$2,resolved_at=now(),resolution_reason=$3 where id=$1`,[r.id,actor,reason]);
 return {migrationId:migration.id,scaleId,nodeMappings,edgeMappings};
}
