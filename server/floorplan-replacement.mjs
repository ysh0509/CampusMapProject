import {proposeDraftMigrationCandidate} from './local-indoor.mjs';
import {activateMappedFloor} from './floorplan-migration.mjs';
const CAMPUS='10000000-0000-0000-0000-000000000001';
const fail=(message,statusCode=400)=>Object.assign(Error(message),{statusCode});
const uuid=v=>{if(typeof v!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v))throw fail('교체 초안 식별자 오류');return v;};
export async function floorReplacementCommand(pool,actor,body,authenticated=false){
 const replacementId=uuid(body.replacementId),reason=String(body.reason||'').trim();
 if(!['cancel_replacement','activate_replacement','activate_mapped_replacement','propose_migration_node','propose_migration_edge'].includes(body.action)||body.confirmObserved!==true||!reason||reason.length>500)throw fail('교체 작업의 명시적 확인 및 근거 필요');
 const c=await pool.connect();try{
  await c.query('begin');
  if(authenticated){const a=await c.query("select id from campus_flow.admin_principals where id=$1 and is_active and role in ('APPROVER','SUPER_ADMIN') for share",[actor]);if(!a.rowCount)throw fail('현재 승인 권한 필요',403);}
  const hint=(await c.query('select floor_id from campus_geo.floor_plan_replacements where id=$1',[replacementId])).rows[0];if(!hint)throw fail('교체 초안 없음',404);
  // Order every affected floor lock before any plan/node row lock. If a
  // concurrent editor introduced a new connector during preparation, retry
  // rather than obtaining an additional out-of-order lock.
  const affected=async()=>{const rows=(await c.query(`select distinct other.floor_id from campus_flow.routing_edges e join campus_flow.routing_nodes n on n.id=e.from_node_id or n.id=e.to_node_id join campus_flow.routing_nodes other on other.id=case when n.id=e.from_node_id then e.to_node_id else e.from_node_id end where e.is_active and n.floor_id=$1 and n.is_active and other.is_active and other.floor_id is not null`,[hint.floor_id])).rows;return [...new Set([hint.floor_id,...rows.map(v=>v.floor_id)])].sort();};
  const floors=body.action==='activate_mapped_replacement'?await affected():[hint.floor_id];
  for(const id of floors)await c.query('select pg_advisory_xact_lock(hashtext($1))',['campus-floor:'+id]);
  if(body.action==='activate_mapped_replacement'&&JSON.stringify(await affected())!==JSON.stringify(floors))throw fail('연결된 층 범위가 변경되었습니다. 대응표를 다시 확인하십시오.',409);
  const r=(await c.query(`select v.*,p.is_current prior_current,d.is_current draft_current,b.campus_id from campus_geo.floor_plan_replacements v join campus_flow.floor_plans p on p.id=v.prior_plan_id join campus_flow.floor_plans d on d.id=v.draft_plan_id join campus_flow.floors f on f.id=v.floor_id join campus_flow.buildings b on b.id=f.building_id and b.campus_id=$2 where v.id=$1 for update of v,p,d`,[replacementId,CAMPUS])).rows[0];
  if(!r||!['DRAFT','REVIEWED'].includes(r.state)||r.draft_current)throw fail('처리 가능한 교체 초안이 아닙니다.',409);
  const action=body.action;let mapped=null;
  if(['propose_migration_node','propose_migration_edge'].includes(action)){const result=await proposeDraftMigrationCandidate(c,actor,r,body,reason);await c.query('commit');return {...result,replacementId,stagedOnly:true};}
  if(action==='cancel_replacement'){
   await c.query(`update campus_geo.floor_plan_replacements set state='CANCELLED',resolved_by=$2,resolved_at=now(),resolution_reason=$3 where id=$1`,[replacementId,actor,reason]);
  }else if(action==='activate_mapped_replacement'){
   if(r.state!=='REVIEWED'||!r.prior_current||!r.reviewed_reconstruction_id)throw fail('현재 원본과 별도 재도면 검토가 필요합니다.',409);mapped=await activateMappedFloor(c,actor,r,body,reason);
  }else{
   if(r.state!=='REVIEWED'||!r.prior_current||!r.reviewed_reconstruction_id)throw fail('현재 원본과 별도 재도면 검토가 필요합니다.',409);
   await c.query('select id from campus_geo.floor_reconstructions where source_plan_id=$1 and is_active for update',[r.prior_plan_id]);
   const counts=(await c.query(`select
    (select count(*)::int from campus_flow.routing_nodes where floor_id=$1 and is_active) nodes,
    (select count(*)::int from campus_flow.routing_edges e join campus_flow.routing_nodes a on a.id=e.from_node_id join campus_flow.routing_nodes b on b.id=e.to_node_id where e.is_active and (a.floor_id=$1 or b.floor_id=$1)) edges,
    (select count(*)::int from campus_geo.floor_reconstructions rr join campus_geo.walkable_areas wa on wa.reconstruction_id=rr.id join campus_geo.current_walkable_area_reviews wr on wr.area_id=wa.id and wr.state='OPEN' where rr.source_plan_id=$2 and rr.is_active) areas,
    (select count(*)::int from campus_geo.current_room_reviews v join campus_geo.floor_reconstructions rr on rr.id=v.reconstruction_id where rr.source_plan_id=$2 and rr.is_active) room_labels,
    (select count(*)::int from campus_geo.current_facility_reviews v join campus_geo.floor_reconstructions rr on rr.id=v.reconstruction_id where rr.source_plan_id=$2 and rr.is_active) facility_labels`,[r.floor_id,r.prior_plan_id])).rows[0];
   // An active graph must not silently disappear. A separate fully bound
   // migration is required; this activation is only for floors without an
   // active graph. Do not deactivate, migrate or reconstruct their links.
   if(counts.nodes||counts.edges||counts.areas||counts.room_labels||counts.facility_labels)throw fail('기존 승인 노드·연결·개방영역·호실 또는 시설이 있습니다. 재정합 및 의존성 전환 검토 없이는 교체할 수 없습니다.',409);
   const reviewed=(await c.query(`select id from campus_geo.floor_reconstructions where id=$1 and source_plan_id=$2 and status='APPROVED' and not is_active for update`,[r.reviewed_reconstruction_id,r.draft_plan_id])).rows[0];if(!reviewed)throw fail('확인된 교체 재도면 없음',409);
   await c.query(`update campus_geo.floor_reconstructions set is_active=false where source_plan_id=$1 and is_active`,[r.prior_plan_id]);
   await c.query(`update campus_flow.floor_plans set is_current=false where id=$1 and is_current`,[r.prior_plan_id]);
   await c.query(`update campus_flow.floor_plans set is_current=true where id=$1 and not is_current`,[r.draft_plan_id]);
   await c.query(`update campus_geo.floor_reconstructions set is_active=true where id=$1 and status='APPROVED'`,[reviewed.id]);
   await c.query(`update campus_geo.floor_plan_replacements set state='ACTIVATED',resolved_by=$2,resolved_at=now(),resolution_reason=$3 where id=$1`,[replacementId,actor,reason]);
  }
  await c.query(`insert into campus_flow.audit_events(actor_id,action,target_type,target_id,risk_level,approval_required,after_state,reason) values((select id from campus_flow.admin_principals where id=$1),$2,'floor_replacement',$3,'HIGH',true,$4::jsonb,$5)`,[actor,action==='cancel_replacement'?'LOCAL_FLOOR_REPLACEMENT_CANCEL':'LOCAL_FLOOR_REPLACEMENT_ACTIVATE',replacementId,JSON.stringify({priorPlanId:r.prior_plan_id,draftPlanId:r.draft_plan_id,publicGraphChanged:mapped!==null,previousPlanPreserved:true,migrationId:mapped?.migrationId??null}),reason]);
  await c.query('commit');return {id:replacementId,state:action==='cancel_replacement'?'CANCELLED':'ACTIVATED',planId:r.draft_plan_id,priorPlanId:r.prior_plan_id,mapped};
 }catch(e){await c.query('rollback').catch(()=>{});throw e;}finally{c.release();}
}
