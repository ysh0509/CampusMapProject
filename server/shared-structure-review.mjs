const err=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const campus='10000000-0000-0000-0000-000000000001';
const uuid=v=>{if(typeof v!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v))throw err('공유 구조 식별자 오류');return v;};
export async function listSharedStructures(pool){
 const [structures,members,links,access,observations]=await Promise.all([
  pool.query('select id,code,name,source_ref from campus_geo.physical_building_structures where campus_id=$1 order by code',[campus]),
  pool.query('select m.*,b.name,b.code from campus_geo.current_structure_members m join campus_flow.buildings b on b.id=m.building_id where b.campus_id=$1 order by b.name',[campus]),
  pool.query(`select l.*,exists(select 1 from campus_geo.current_verified_structure_links v where v.id=l.id) verified_active from campus_geo.structure_floor_links l join campus_geo.physical_building_structures s on s.id=l.structure_id where s.campus_id=$1 order by l.id`,[campus]),
  pool.query('select a.* from campus_geo.structure_access_observations a join campus_geo.physical_building_structures s on s.id=a.structure_id where s.campus_id=$1 order by a.access_key',[campus]),pool.query('select a.* from campus_geo.structure_connection_observations a join campus_geo.physical_building_structures s on s.id=a.structure_id where s.campus_id=$1 order by a.observation_key',[campus])
 ]);
 return {structures:structures.rows,members:members.rows,links:links.rows,access:access.rows,connectionObservations:observations.rows};
}
export async function sharedStructureCommand(pool,actor,body,authenticated=false){
 if(body.confirmObserved!==true)throw err('공유 구조/층간 실제 근거 확인이 필요합니다.');
 const reason=String(body.reason||'').trim().slice(0,500),source=String(body.source||'').trim().slice(0,1000);
 if(!reason||!source)throw err('검토 근거를 적어주십시오.');
 const c=await pool.connect();try{await c.query('begin');
  if(authenticated){const a=await c.query("select id from campus_flow.admin_principals where id=$1 and is_active and role in ('APPROVER','SUPER_ADMIN') for share",[actor]);if(!a.rowCount)throw err('현재 승인 권한 필요',403);}
  let r,target;
  if(body.action==='review_structure_member'){
   const sid=uuid(body.structureId),bid=uuid(body.buildingId),state=body.state;if(!['VERIFIED','REVOKED'].includes(state))throw err('구조 검토 상태 오류');
   if(!(await c.query('select id from campus_geo.physical_building_structures where id=$1 and campus_id=$2 for update',[sid,campus])).rowCount)throw err('공유 구조 없음',404);
   if(!(await c.query('select 1 from campus_geo.physical_structure_members m join campus_geo.physical_building_structures s on s.id=m.structure_id where m.structure_id=$1 and m.building_id=$2 and s.campus_id=$3',[sid,bid,campus])).rowCount)throw err('공유 구조 구성원 없음',404);
   r=(await c.query(`insert into campus_geo.structure_member_reviews(structure_id,building_id,state,reviewer_id,reason,source_ref) values($1,$2,$3,$4,$5,$6::jsonb) returning *`,[sid,bid,state,actor,reason,JSON.stringify({source})])).rows[0];target=sid;
  }else if(body.action==='verify_structure_floor_link'){
   const sid=uuid(body.structureId),a=uuid(body.fromFloorId),b=uuid(body.toFloorId),className=body.connectorClass,delta=body.elevationDifferenceM;
   if(a===b||!['PASSAGE','VERTICAL'].includes(className)||typeof delta!=='number'||!Number.isFinite(delta)||Math.abs(delta)>100||(className==='PASSAGE'&&Math.abs(delta)>.5))throw err('공유 구조의 층 관계/실측 높이 차이 오류');
   if(!(await c.query('select id from campus_geo.physical_building_structures where id=$1 and campus_id=$2 for update',[sid,campus])).rowCount)throw err('공유 구조 없음',404);
   await c.query('select pg_advisory_xact_lock(hashtext($1))',['shared-floor:'+sid+':'+[a,b].sort().join(':')]);
   if((await c.query(`select 1 from campus_geo.current_verified_structure_links where structure_id=$1 and ((from_floor_id=$2 and to_floor_id=$3) or (from_floor_id=$3 and to_floor_id=$2)) and connector_class=$4`,[sid,a,b,className])).rowCount)throw err('이미 확인된 층 관계입니다.',409);
   r=(await c.query(`insert into campus_geo.structure_floor_links(structure_id,from_floor_id,to_floor_id,relationship_state,source_ref,physical_elevation_difference_m,reviewed_at,reviewed_by,connector_class) values($1,$2,$3,'VERIFIED',$4::jsonb,$5,now(),$6,$7) returning *`,[sid,a,b,JSON.stringify({source,reason}),delta,actor,className])).rows[0];target=r.id;
  }else if(body.action==='review_structure_floor_link'){
   const id=uuid(body.linkId),state=body.state;if(!['VERIFIED','REVOKED'].includes(state))throw err('층 관계 검토 상태 오류');
   if(!(await c.query('select s.id from campus_geo.structure_floor_links l join campus_geo.physical_building_structures s on s.id=l.structure_id where l.id=$1 and s.campus_id=$2 for update of s',[id,campus])).rowCount)throw err('층 관계 없음',404);
   r=(await c.query('insert into campus_geo.structure_floor_link_reviews(link_id,state,reviewer_id,reason) values($1,$2,$3,$4) returning *',[id,state,actor,reason])).rows[0];target=id;
  }else throw err('지원하지 않는 공유 구조 명령');
  await c.query(`insert into campus_flow.audit_events(actor_id,action,target_type,target_id,risk_level,approval_required,after_state,reason) values((select id from campus_flow.admin_principals where id=$1),'LOCAL_SHARED_STRUCTURE_REVIEW','physical_structure',$2,'HIGH',true,$3::jsonb,$4)`,[actor,target,JSON.stringify(r),reason]);await c.query('commit');return r;
 }catch(e){await c.query('rollback').catch(()=>{});if(['23514','23503'].includes(e.code))throw err(e.message,409);throw e;}finally{c.release();}
}
