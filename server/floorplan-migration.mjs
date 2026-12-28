import {createHash} from 'node:crypto';
import {operationsMigrationPreview,bindOperationsMigration,applyOperationsMigration} from './floorplan-operations-migration.mjs';
import {reviewRoomLabelInTransaction} from './floorplan-reconstruction.mjs';
import {walkableAreaInTransaction} from './walkable-area-review.mjs';
import {reviewFacilityInTransaction} from './floorplan-facilities.mjs';
import {reviewIndoorCandidateInTransaction,promoteMigratedConnector} from './local-indoor.mjs';
const CAMPUS='10000000-0000-0000-0000-000000000001',GEN='21000000-0000-0000-0000-000000000004',MANUAL_GEN='21000000-0000-0000-0000-000000000003';
const fail=(m,s=409)=>Object.assign(Error(m),{statusCode:s});
const uid=v=>typeof v==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
// Only the common connector shapes created by the normal indoor review
// path are eligible. Unmodelled metadata is blocked, never discarded.
export function classifyConnectorDependencies(nodes,externalNodes,externalEdges,entrances,sharedLinks){
 const inside=new Map(nodes.map(n=>[n.id,n])),outside=new Map(externalNodes.map(n=>[n.id,n])),links=new Map(sharedLinks.map(l=>[l.id,l])),usedEntrances=new Set(),connectors=[];
 let unsupported=0;
 for(const edge of externalEdges){
  const ia=inside.get(edge.from_node_id),ib=inside.get(edge.to_node_id),inner=ia||ib,other=outside.get(ia?edge.to_node_id:edge.from_node_id);
  const distance=Number(edge.distance_m),accessible=!['STAIRS','ESCALATOR'].includes(edge.kind);
  const typical=inner&&!((ia&&ib)||(!ia&&!ib))&&other?.is_active&&other.approved_at&&other.approved_by&&other.campus_id===CAMPUS&&edge.coordinate_space==='FLOOR_IMAGE'&&edge.points===null&&Array.isArray(edge.source_path)&&edge.source_path.length===0&&edge.walkable===true&&edge.accessible===accessible&&edge.accessibility_status==='UNKNOWN'&&edge.grade_quality==='UNKNOWN'&&edge.slope_ratio===null&&Number.isFinite(distance)&&distance>=.01&&distance<=1000&&Math.abs(Number(edge.base_cost)-distance)<1e-6&&edge.has_stairs===(edge.kind==='STAIRS')&&edge.has_elevator===(edge.kind==='ELEVATOR')&&edge.has_escalator===(edge.kind==='ESCALATOR')&&['FORWARD','BIDIRECTIONAL'].includes(edge.direction);
  if(!typical){unsupported++;continue;}
  const a=ia?inner:other,b=ia?other:inner;
  if(edge.from_floor_plan_id!==(a.floor_plan_id??null)||edge.to_floor_plan_id!==(b.floor_plan_id??null)){unsupported++;continue;}
  let entrance=null,relation=null;
  if(edge.scope==='TRANSFER'&&edge.kind==='TRANSFER'&&other.scope==='OUTDOOR'&&other.floor_id===null&&edge.shared_structure_link_id===null){
   const matches=entrances.filter(v=>v.indoor_node_id===inner.id&&v.outdoor_node_id===other.id&&v.floor_id===inner.floor_id&&v.building_id===inner.building_id&&v.kind==='OUTDOOR_TRANSFER'&&v.space_id===null&&v.accessible===true);
   if(matches.length!==1||usedEntrances.has(matches[0].id)){unsupported++;continue;}entrance=matches[0];relation='TRANSFER';usedEntrances.add(entrance.id);
  }else if(edge.scope==='INDOOR'&&other.scope==='INDOOR'&&other.floor_id!==inner.floor_id&&other.coordinate_space==='FLOOR_IMAGE'&&other.plan_current===true&&other.floor_plan_id){
   if((edge.kind==='STAIRS'&&(inner.kind!=='STAIR'||other.kind!=='STAIR'))||(edge.kind==='ELEVATOR'&&(inner.kind!=='ELEVATOR'||other.kind!=='ELEVATOR'))){unsupported++;continue;}
   const shared=edge.shared_structure_link_id&&links.get(edge.shared_structure_link_id);
   if(inner.building_id===other.building_id&&edge.shared_structure_link_id===null&&['STAIRS','ELEVATOR','ESCALATOR'].includes(edge.kind))relation='SAME_BUILDING_VERTICAL';
   else if(inner.building_id!==other.building_id&&shared?.verified_active&&((shared.from_floor_id===inner.floor_id&&shared.to_floor_id===other.floor_id)||(shared.to_floor_id===inner.floor_id&&shared.from_floor_id===other.floor_id))&&((shared.connector_class==='PASSAGE'&&edge.kind==='WALK')||(shared.connector_class==='VERTICAL'&&['STAIRS','ELEVATOR','ESCALATOR'].includes(edge.kind))))relation='SHARED_STRUCTURE';
  }
  if(!relation){unsupported++;continue;}
  connectors.push({id:edge.id,edge,innerNodeId:inner.id,externalNode:other,entrance,relation});
 }
 return {connectors,unsupported,unmatchedEntrances:entrances.filter(e=>!usedEntrances.has(e.id)).length};
}
export async function migrationPreview(c,r,lock=false){
 const nodes=(await c.query(`select id,name,scope::text,kind::text,building_id,floor_id,coordinate_space::text,st_asgeojson(position)::jsonb->'coordinates' point,space_id,room_feature_ordinal,elevation_m,accessible,accessibility_status,floor_plan_id,reconstruction_id,approved_at from campus_flow.routing_nodes where floor_id=$1 and is_active order by id ${lock?'for update':''}`,[r.floor_id])).rows;
 const nodeIds=nodes.map(n=>n.id),nodeSet=new Set(nodeIds);
 const allEdges=(await c.query(`select e.id,e.from_node_id,e.to_node_id,e.scope::text,e.kind::text,e.direction::text,e.coordinate_space::text,st_asgeojson(e.path_geometry)::jsonb->'coordinates' points,e.source_path,e.distance_m,e.base_cost,e.slope_ratio,e.grade_quality,e.walkable,e.accessible,e.accessibility_status,e.has_stairs,e.has_elevator,e.has_escalator,e.from_floor_plan_id,e.to_floor_plan_id,e.shared_structure_link_id,e.approved_at from campus_flow.routing_edges e where e.is_active and (e.from_node_id=any($1::uuid[]) or e.to_node_id=any($1::uuid[])) order by e.id ${lock?'for update':''}`,[nodeIds])).rows;
 const edges=allEdges.filter(e=>e.scope==='INDOOR'&&nodeSet.has(e.from_node_id)&&nodeSet.has(e.to_node_id)&&e.shared_structure_link_id===null),edgeSet=new Set(edges.map(e=>e.id));
 const externalEdges=allEdges.filter(e=>!edgeSet.has(e.id)),edgeIds=allEdges.map(e=>e.id);
 const externalIds=[...new Set(externalEdges.flatMap(e=>[e.from_node_id,e.to_node_id]).filter(id=>!nodeSet.has(id)))];
 const externalNodes=externalIds.length?(await c.query(`select n.id,n.name,n.campus_id,n.scope::text,n.kind::text,n.floor_id,n.building_id,n.floor_plan_id,n.reconstruction_id,n.coordinate_space::text,st_asgeojson(n.position)::jsonb->'coordinates' point,n.approved_at,n.approved_by,n.is_active,p.is_current plan_current from campus_flow.routing_nodes n left join campus_flow.floor_plans p on p.id=n.floor_plan_id where n.id=any($1::uuid[]) order by n.id ${lock?'for share of n':''}`,[externalIds])).rows:[];
 const entrances=(await c.query(`select id,building_id,floor_id,space_id,indoor_node_id,outdoor_node_id,kind::text,name,accessible from campus_flow.entrances where is_active and (indoor_node_id=any($1::uuid[]) or outdoor_node_id=any($1::uuid[])) order by id ${lock?'for update':''}`,[nodeIds])).rows;
 const linkIds=[...new Set(externalEdges.map(e=>e.shared_structure_link_id).filter(Boolean))];
 if(lock&&linkIds.length)await c.query(`select s.id from campus_geo.physical_building_structures s where s.id in(select l.structure_id from campus_geo.structure_floor_links l where l.id=any($1::uuid[])) order by s.id for share`,[linkIds]);
 const sharedLinks=linkIds.length?(await c.query(`select l.id,l.structure_id,l.from_floor_id,l.to_floor_id,l.connector_class,l.physical_elevation_difference_m,exists(select 1 from campus_geo.current_verified_structure_links v where v.id=l.id) verified_active,(select max(id) from campus_geo.structure_floor_link_reviews v where v.link_id=l.id) latest_link_review,(select max(r.id) from campus_geo.structure_member_reviews r where r.structure_id=l.structure_id) latest_member_review from campus_geo.structure_floor_links l where l.id=any($1::uuid[]) order by l.id`,[linkIds])).rows:[];
 const classified=classifyConnectorDependencies(nodes,externalNodes,externalEdges,entrances,sharedLinks);
 const candidates=(await c.query(`select id,entity_kind::text,status::text,original_payload from campus_flow.candidates where campus_id=$1 and (generator_version_id=$2 or (generator_version_id=$5 and original_payload->>'migrationReplacementId'=$6)) and original_payload->>'reconstructionId'=$3 and original_payload->>'planId'=$4 order by id ${lock?'for update':''}`,[CAMPUS,GEN,r.reviewed_reconstruction_id,r.draft_plan_id,MANUAL_GEN,r.id])).rows;
 // Only the active prior reconstruction's reviewed labels/symbols and
 // node-referenced room boundaries are carried forward; OCR is not authority.
 const rooms=(await c.query(`select f.reconstruction_id,f.ordinal,f.candidate_label,rv.id review_id,rv.label,rv.door_node_id,(geometrytype(f.geometry)='POLYGON' and st_isvalid(f.geometry)) valid,st_asgeojson(coalesce(f.label_anchor,st_pointonsurface(f.geometry)))::jsonb->'coordinates' anchor from campus_geo.floor_vector_features f join campus_geo.floor_reconstructions q on q.id=f.reconstruction_id and q.source_plan_id=$1 and q.is_active left join campus_geo.current_room_reviews rv on rv.reconstruction_id=f.reconstruction_id and rv.feature_ordinal=f.ordinal where f.kind='ROOM_BOUNDARY' and (rv.id is not null or exists(select 1 from campus_flow.routing_nodes n where n.id=any($2::uuid[]) and n.reconstruction_id=f.reconstruction_id and n.room_feature_ordinal=f.ordinal)) order by f.ordinal`,[r.prior_plan_id,nodeIds])).rows;
 const facilities=(await c.query(`select f.reconstruction_id,f.ordinal,f.kind,f.candidate_label,v.id review_id,v.facility_type,v.label,v.node_id,(geometrytype(f.geometry)='POINT') valid,st_asgeojson(f.geometry)::jsonb->'coordinates' anchor from campus_geo.current_facility_reviews v join campus_geo.floor_vector_features f on f.reconstruction_id=v.reconstruction_id and f.ordinal=v.feature_ordinal join campus_geo.floor_reconstructions q on q.id=f.reconstruction_id and q.source_plan_id=$1 and q.is_active order by f.ordinal`,[r.prior_plan_id])).rows;
 const draftFeatures=(await c.query(`select ordinal,kind,candidate_label,case when kind in('ROOM_BOUNDARY','CORRIDOR') then geometrytype(geometry)='POLYGON' and st_isvalid(geometry) else geometrytype(geometry)='POINT' end valid,st_asgeojson(coalesce(label_anchor,st_pointonsurface(geometry)))::jsonb->'coordinates' anchor,md5(st_asbinary(geometry)::text) geometry_digest from campus_geo.floor_vector_features where reconstruction_id=$1 and kind in('ROOM_BOUNDARY','CORRIDOR','EXIT','STAIR','ELEVATOR','RESTROOM','FACILITY_UNKNOWN') order by ordinal`,[r.reviewed_reconstruction_id])).rows;
 const areas=(await c.query(`select a.id,a.reconstruction_id,a.scale_id,a.source_feature_ordinal,f.kind source_kind,a.name,st_asgeojson(a.polygon)::jsonb->'coordinates' rings,v.id review_id,v.state,v.congestion,(select array_agg(p.node_id order by p.node_id) from campus_geo.walkable_area_portals p where p.area_id=a.id) portals from campus_geo.walkable_areas a join campus_geo.floor_reconstructions q on q.id=a.reconstruction_id and q.source_plan_id=$1 and q.is_active join campus_geo.current_walkable_area_reviews v on v.area_id=a.id left join campus_geo.floor_vector_features f on f.reconstruction_id=a.reconstruction_id and f.ordinal=a.source_feature_ordinal order by a.id`,[r.prior_plan_id])).rows;
 const roomByOrdinal=new Map(rooms.map(q=>[q.ordinal,q]));
 const operations=await operationsMigrationPreview(c,nodeIds,edgeIds,lock);
 const dep={future_route_reviews:operations.future.filter(r=>r.review_kind!=='RESTRICTION').length,legacy_route_state:operations.legacy.length};
 dep.entrances=classified.unmatchedEntrances;dep.external_edges=classified.unsupported;dep.room_labels=rooms.filter(x=>!x.valid||(x.door_node_id&&!nodeSet.has(x.door_node_id))).length;dep.facilities=facilities.filter(x=>!x.valid||(x.node_id&&!nodeSet.has(x.node_id))).length;dep.walkable_areas=areas.filter(a=>!['OPEN','CLOSED'].includes(a.state)||!Array.isArray(a.portals)||a.portals.length<2||a.portals.length>32||a.portals.some(id=>!nodeSet.has(id))).length;
 dep.unsupported_nodes=nodes.filter(n=>n.scope!=='INDOOR'||n.coordinate_space!=='FLOOR_IMAGE'||n.floor_plan_id!==r.prior_plan_id||n.space_id!==null||(n.room_feature_ordinal!==null&&(!roomByOrdinal.has(n.room_feature_ordinal)||n.reconstruction_id!==roomByOrdinal.get(n.room_feature_ordinal).reconstruction_id))||n.elevation_m!==null||!n.accessible||n.accessibility_status!=='UNKNOWN').length;
 dep.unsupported_edges=edges.filter(e=>e.coordinate_space!=='FLOOR_IMAGE'||!e.walkable||e.accessible!==!['STAIRS','ESCALATOR'].includes(e.kind)||e.accessibility_status!=='UNKNOWN'||e.grade_quality!=='UNKNOWN'||e.slope_ratio!==null||!['WALK','STAIRS','ELEVATOR','RAMP','ESCALATOR'].includes(e.kind)||e.has_stairs!==(e.kind==='STAIRS')||e.has_elevator!==(e.kind==='ELEVATOR')||e.has_escalator!==(e.kind==='ESCALATOR')||Math.abs(e.base_cost-e.distance_m)>1e-6).length;
 if(nodes.length>512||allEdges.length>2048||classified.connectors.length>128||rooms.length>512||facilities.length>512||areas.length>128||operations.hardware.length>512||operations.cameras.length>512||operations.restrictions.length>512||operations.congestion.length>512)dep.migration_capacity=1;
 const blockers=Object.entries(dep).filter(([,v])=>v>0).map(([key,count])=>({key,count}));
 const token=digest({prior:r.prior_plan_id,draft:r.draft_plan_id,reviewed:r.reviewed_reconstruction_id,nodes,allEdges,externalNodes,entrances,sharedLinks,rooms,facilities,areas,draftFeatures,candidates,operations,dep});
 const slim=c=>{const p=c.original_payload;return {id:c.id,entity_kind:c.entity_kind,status:c.status,original_payload:{name:p.name,kind:p.kind,point:p.point,localKey:p.localKey??(p.migrationReplacementId?'manual-'+c.id.slice(0,8):null),fromCandidateId:p.fromCandidateId,toCandidateId:p.toCandidateId,direction:p.direction,lengthPx:p.lengthPx,roomFeatureOrdinal:p.roomFeatureOrdinal??null}};};
 return {nodes,edges,connectors:classified.connectors,rooms,facilities,areas,operations,draftAreas:draftFeatures.filter(f=>['ROOM_BOUNDARY','CORRIDOR'].includes(f.kind)&&f.valid),draftRooms:draftFeatures.filter(f=>f.kind==='ROOM_BOUNDARY'&&f.valid),draftFacilities:draftFeatures.filter(f=>!['ROOM_BOUNDARY','CORRIDOR'].includes(f.kind)&&f.valid),draftNodes:candidates.filter(c=>c.entity_kind==='NODE'&&c.status==='CANDIDATE').map(slim),draftEdges:candidates.filter(c=>c.entity_kind==='EDGE'&&c.status==='CANDIDATE').map(slim),blockers,graphToken:token};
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
function bindConnectorMappings(values,prior,confirmed){
 if(!Array.isArray(values)||values.length!==prior.length||values.length>128)throw fail('모든 실내외·층간 연결의 실제 측정 거리와 대응 확인이 필요합니다.',400);
 if(prior.length&&confirmed!==true)throw fail('외부 연결 물리 관계와 측정값을 별도로 확인하십시오.',400);
 const known=new Map(prior.map(c=>[c.id,c])),mapped=new Map();
 for(const x of values){if(!x||!uid(x.oldId)||mapped.has(x.oldId)||!known.has(x.oldId)||x.confirmPhysical!==true||typeof x.distanceM!=='number'||!Number.isFinite(x.distanceM)||x.distanceM<.01||x.distanceM>1000)throw fail('실내외·층간 연결 대응 중복 또는 실측거리 오류',400);mapped.set(x.oldId,{...known.get(x.oldId),distanceM:x.distanceM});}
 return mapped;
}
function bindFeatureMappings(values,prior,candidates,confirmed,label){
 if(!Array.isArray(values)||values.length!==prior.length||values.length>512)throw fail('모든 기존 '+label+'의 새 도면 대응을 지정하십시오.',400);
 if(prior.length&&confirmed!==true)throw fail(label+' 실제 공간 및 표식 대응을 별도로 확인하십시오.',400);
 const old=new Map(prior.map(x=>[x.ordinal,x])),fresh=new Map(candidates.map(x=>[x.ordinal,x])),mapped=new Map(),used=new Set();
 for(const v of values){if(!v||!Number.isInteger(v.oldOrdinal)||!Number.isInteger(v.newOrdinal)||!old.has(v.oldOrdinal)||!fresh.has(v.newOrdinal)||mapped.has(v.oldOrdinal)||used.has(v.newOrdinal)||v.confirmPhysical!==true)throw fail(label+' 대응 중복 또는 범위 오류',400);mapped.set(v.oldOrdinal,{old:old.get(v.oldOrdinal),fresh:fresh.get(v.newOrdinal)});used.add(v.newOrdinal);}
 return mapped;
}
function bindAreaMappings(values,prior,candidates,rooms,confirmed){
 if(!Array.isArray(values)||values.length!==prior.length||values.length>128)throw fail('모든 기존 보행 영역의 새 외곽과 포털 대응을 지정하십시오.',400);
 if(prior.length&&confirmed!==true)throw fail('보행 영역과 장애물의 실제 대응을 별도로 확인하십시오.',400);
 const old=new Map(prior.map(x=>[x.id,x])),fresh=new Map(candidates.map(x=>[x.ordinal,x])),mapped=new Map();
 for(const v of values){
  if(!v||!uid(v.oldId)||!old.has(v.oldId)||mapped.has(v.oldId)||v.confirmPhysical!==true)throw fail('보행 영역 대응 중복 또는 실제 확인 누락',400);
  const a=old.get(v.oldId),ordinal=v.newFeatureOrdinal??null,f=ordinal===null?null:fresh.get(ordinal),rings=v.rings??null;
  if((ordinal!==null&&(!Number.isInteger(ordinal)||!f))||(rings===null&&!f)||(rings!==null&&(!Array.isArray(rings)||rings.length<1||rings.reduce((n,r)=>n+(Array.isArray(r)?r.length:129),0)>128)))throw fail('새 보행 영역 기하 범위 오류',400);
  if(a.source_feature_ordinal!==null&&(!f||f.kind!==a.source_kind))throw fail('원천 공간에 결속된 보행 영역의 새 원천 유형 불일치',409);
  const room=a.source_kind==='ROOM_BOUNDARY'&&rooms.get(a.source_feature_ordinal);if(room&&f.ordinal!==room.fresh.ordinal)throw fail('호실 대응과 보행 영역 원천의 새 경계 불일치',409);
  mapped.set(a.id,{old:a,newFeatureOrdinal:ordinal,rings});
 }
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
 if((!preview.nodes.length&&!preview.rooms.length&&!preview.facilities.length)||preview.blockers.length)throw fail('외부 연결 또는 별도 승인 의존성이 있습니다. 해당 전환 검토를 완료해야 합니다.');
 if(preview.graphToken!==body.graphToken)throw fail('기존 지도 또는 초안 후보가 변경되었습니다. 대응표를 새로 확인하십시오.');
 const nodes=bindMappings(body.nodeMappings,preview.nodes,preview.draftNodes,'node'),edges=bindMappings(body.edgeMappings,preview.edges,preview.draftEdges,'edge'),connectors=bindConnectorMappings(body.connectorMappings??[],preview.connectors,body.confirmConnectorMappings),rooms=bindFeatureMappings(body.roomMappings??[],preview.rooms,preview.draftRooms,body.confirmFeatureMappings,'호실'),facilities=bindFeatureMappings(body.facilityMappings??[],preview.facilities,preview.draftFacilities,body.confirmFeatureMappings,'시설'),areas=bindAreaMappings(body.areaMappings??[],preview.areas,preview.draftAreas,rooms,body.confirmAreaMappings),operations=bindOperationsMigration(body.operationsMappings,preview.operations,body.confirmOperationalMappings);
 for(const {old,candidate} of nodes.values()){
  if(old.kind!==candidate.original_payload.kind)throw fail('노드 유형이 변경되는 대응은 별도 검토가 필요합니다.');
  const next=candidate.original_payload.roomFeatureOrdinal??null;
  if(old.room_feature_ordinal===null?next!==null:next!==rooms.get(old.room_feature_ordinal)?.fresh.ordinal)throw fail('기존 호실 출입 노드와 대응된 새 공간의 결속이 일치해야 합니다.',409);
 }
 for(const {old,candidate} of edges.values()){
  const p=candidate.original_payload,a=nodes.get(old.from_node_id)?.candidate.id,b=nodes.get(old.to_node_id)?.candidate.id;
  if(old.kind!==p.kind||old.direction!==p.direction||!a||!b||!((p.fromCandidateId===a&&p.toCandidateId===b)||(old.direction==='BIDIRECTIONAL'&&p.fromCandidateId===b&&p.toCandidateId===a)))throw fail('기존 통행 엣지의 끝점·종류·방향을 보존하지 않는 대응입니다.');
 }
 const rec=(await c.query(`select id,width,height from campus_geo.floor_reconstructions where id=$1 and source_plan_id=$2 and status='APPROVED' and not is_active for update`,[r.reviewed_reconstruction_id,r.draft_plan_id])).rows[0];if(!rec)throw fail('확인된 교체 재도면 없음');
 const scale=getScale(body,rec);
 // Old and new graphs switch in one transaction. No intermediate public
 // snapshot is visible. Existing UUIDs and approvals remain historical.
 const retiredEntrances=preview.connectors.filter(x=>x.entrance).map(x=>x.entrance.id);
 if(retiredEntrances.length){const n=await c.query('update campus_flow.entrances set is_active=false where id=any($1::uuid[]) and is_active',[retiredEntrances]);if(n.rowCount!==retiredEntrances.length)throw fail('출입구 상태가 변경되었습니다.',409);}
 const retiredEdges=[...preview.edges.map(e=>e.id),...preview.connectors.map(c=>c.id)];const oldEdges=await c.query('update campus_flow.routing_edges set is_active=false where id=any($1::uuid[]) and is_active',[retiredEdges]);if(oldEdges.rowCount!==retiredEdges.length)throw fail('기존 연결 상태가 변경되었습니다.',409);
 await c.query('update campus_flow.routing_nodes set is_active=false where id=any($1::uuid[]) and is_active',[preview.nodes.map(n=>n.id)]);
 await c.query('update campus_geo.floor_reconstructions set is_active=false where source_plan_id=$1 and is_active',[r.prior_plan_id]);
 await c.query('update campus_flow.floor_plans set is_current=false where id=$1 and is_current',[r.prior_plan_id]);
 await c.query('update campus_flow.floor_plans set is_current=true where id=$1 and not is_current',[r.draft_plan_id]);
 await c.query("update campus_geo.floor_reconstructions set is_active=true where id=$1 and status='APPROVED'",[rec.id]);
 const scaleId=(await c.query(`insert into campus_flow.spatial_scales(floor_plan_id,version,scale_source,pixels_per_metre,reference_measurement,confidence,approved_at,approved_by,reconstruction_id) values($1,(select coalesce(max(version),0)+1 from campus_flow.spatial_scales where floor_plan_id=$1),'MANUAL_TWO_POINTS',$2,$3::jsonb,1,now(),$4,$5) returning id`,[r.draft_plan_id,scale.pixelsPerMetre,JSON.stringify({a:scale.a,b:scale.b,metres:scale.metres,migrationId:r.id}),actor,rec.id])).rows[0].id;
 const nodeMappings=[],edgeMappings=[];
 for(const {old,candidate} of nodes.values()){const p=await reviewIndoorCandidateInTransaction(c,actor,{candidateId:candidate.id,decision:'APPROVED',reason},old.name?{mappedNodeLabel:old.name}:{});nodeMappings.push({oldId:old.id,candidateId:candidate.id,newId:p.promotedId});}
 for(const {old,candidate} of edges.values()){const p=await reviewIndoorCandidateInTransaction(c,actor,{candidateId:candidate.id,decision:'APPROVED',reason});edgeMappings.push({oldId:old.id,candidateId:candidate.id,newId:p.promotedId});}
 const nodeByOld=new Map(nodeMappings.map(n=>[n.oldId,n.newId])),connectorMappings=[],entranceMappings=[];
 for(const x of connectors.values()){
  const e=x.edge,a=nodeByOld.get(e.from_node_id)||e.from_node_id,b=nodeByOld.get(e.to_node_id)||e.to_node_id;
  const p=await promoteMigratedConnector(c,actor,{oldEdge:e,fromNodeId:a,toNodeId:b,distanceM:x.distanceM,entrance:x.entrance,replacementId:r.id,reason});
  connectorMappings.push({oldId:e.id,newId:p.newId,candidateId:p.candidateId,relation:x.relation,externalNodeId:x.externalNode.id,fromNodeId:a,toNodeId:b,previousDistanceM:Number(e.distance_m),distanceM:x.distanceM,kind:e.kind,direction:e.direction,sharedStructureLinkId:e.shared_structure_link_id});
  if(x.entrance)entranceMappings.push({oldId:x.entrance.id,newId:p.newEntranceId,oldEdgeId:e.id,newEdgeId:p.newId,externalNodeId:x.externalNode.id});
 }
 const roomMappings=[],facilityMappings=[];
 for(const {old,fresh} of rooms.values()){
  const mappedDoor=old.door_node_id?nodeByOld.get(old.door_node_id):null;if(old.door_node_id&&!mappedDoor)throw fail('기존 호실 출입 노드 대응 없음');
  let review=null;if(old.review_id!==null)review=await reviewRoomLabelInTransaction(c,actor,{reconstructionId:rec.id,featureOrdinal:fresh.ordinal,decision:'APPROVED',label:old.label,doorNodeId:mappedDoor,reason});
  roomMappings.push({oldReconstructionId:old.reconstruction_id,oldOrdinal:old.ordinal,newReconstructionId:rec.id,newOrdinal:fresh.ordinal,oldReviewId:old.review_id??null,newReviewId:review?.id??null,label:old.label??null,oldDoorNodeId:old.door_node_id??null,newDoorNodeId:mappedDoor});
 }
 for(const {old,fresh} of facilities.values()){
  const mappedNode=old.node_id?nodeByOld.get(old.node_id):null;if(old.node_id&&!mappedNode)throw fail('기존 시설 연결 노드 대응 없음');
  const review=await reviewFacilityInTransaction(c,actor,{reconstructionId:rec.id,featureOrdinal:fresh.ordinal,decision:'APPROVED',facilityType:old.facility_type,label:old.label,nodeId:mappedNode,reason});
  facilityMappings.push({oldReconstructionId:old.reconstruction_id,oldOrdinal:old.ordinal,newReconstructionId:rec.id,newOrdinal:fresh.ordinal,oldReviewId:old.review_id,newReviewId:review.id,facilityType:old.facility_type,label:old.label,oldNodeId:old.node_id??null,newNodeId:mappedNode});
 }
 const areaMappings=[];
 for(const x of areas.values()){
  const portalNodeIds=x.old.portals.map(id=>nodeByOld.get(id));if(portalNodeIds.some(id=>!id)||new Set(portalNodeIds).size!==portalNodeIds.length)throw fail('보행 영역의 기존 포털 대응 누락');
  const result=await walkableAreaInTransaction(c,actor,{action:'create_walkable_area',reconstructionId:rec.id,name:x.old.name,featureOrdinal:x.newFeatureOrdinal,rings:x.rings,portalNodeIds,confirmReviewedArea:true,congestion:Number(x.old.congestion),reason},false,{initialState:x.old.state});
  areaMappings.push({oldId:x.old.id,newId:result.area_id,oldReconstructionId:x.old.reconstruction_id,newReconstructionId:rec.id,oldReviewId:x.old.review_id,oldFeatureOrdinal:x.old.source_feature_ordinal,newFeatureOrdinal:x.newFeatureOrdinal,state:result.state,congestion:result.congestion,oldPortals:x.old.portals,newPortals:portalNodeIds});
 }
 const edgeByOld=new Map([...edgeMappings,...connectorMappings].map(x=>[x.oldId,x.newId]));
 const operationsMappings=await applyOperationsMigration(c,actor,{mappings:operations,nodeByOld,edgeByOld,reason});
 const migration=(await c.query(`insert into campus_geo.floor_replacement_migrations(replacement_id,source_graph_sha256,scale_id,node_mappings,edge_mappings,connector_mappings,entrance_mappings,room_mappings,facility_mappings,area_mappings,operations_mappings,reviewer_id,reason) values($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12,$13) returning id`,[r.id,preview.graphToken,scaleId,JSON.stringify(nodeMappings),JSON.stringify(edgeMappings),JSON.stringify(connectorMappings),JSON.stringify(entranceMappings),JSON.stringify(roomMappings),JSON.stringify(facilityMappings),JSON.stringify(areaMappings),JSON.stringify(operationsMappings),actor,reason])).rows[0];
 await c.query(`update campus_geo.floor_plan_replacements set state='ACTIVATED',resolved_by=$2,resolved_at=now(),resolution_reason=$3 where id=$1`,[r.id,actor,reason]);
 return {migrationId:migration.id,scaleId,nodeMappings,edgeMappings,connectorMappings,entranceMappings,roomMappings,facilityMappings,areaMappings,operationsMappings};
}
