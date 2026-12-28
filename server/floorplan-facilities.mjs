const err=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const uuid=v=>{if(typeof v!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v))throw err('시설 식별자 오류');return v;};
const types=new Set(['EXIT','STAIR','ELEVATOR','RESTROOM','OTHER']);
export async function reviewFacility(pool,actor,body,authenticated=false){
 const c=await pool.connect();try{await c.query('begin');const r=await reviewFacilityInTransaction(c,actor,body,authenticated);await c.query('commit');return r;}catch(e){await c.query('rollback').catch(()=>{});if(e.code==='23514'||e.code==='23503')throw err(e.message,409);throw e;}finally{c.release();}
}
export async function reviewFacilityInTransaction(c,actor,body,authenticated=false){
 const rec=uuid(body.reconstructionId),ordinal=Number(body.featureOrdinal),decision=body.decision;
 if(!Number.isInteger(ordinal)||ordinal<0||!['APPROVED','REJECTED'].includes(decision))throw err('시설 검토 정보 오류');
 const approved=decision==='APPROVED',label=String(body.label||'').trim(),type=body.facilityType;
 if(approved&&(!types.has(type)||!label||label.length>100))throw err('확인한 시설 종류와 이름을 입력하십시오.');
 const node=approved&&body.nodeId?uuid(body.nodeId):null;
  if(authenticated){const a=await c.query("select id from campus_flow.admin_principals where id=$1 and is_active and role in ('APPROVER','SUPER_ADMIN') for share",[actor]);if(!a.rowCount)throw err('현재 승인 권한 필요',403);}
  const active=await c.query(`select id from campus_geo.floor_reconstructions where id=$1 and status='APPROVED' and is_active for share`,[rec]);if(!active.rowCount)throw err('현재 승인된 재도면만 시설 검토 가능',409);
  const result=await c.query(`insert into campus_geo.floor_facility_reviews(reconstruction_id,feature_ordinal,decision,facility_type,label,node_id,reviewer_id,reason) values($1,$2,$3,$4,$5,$6,$7,$8) returning id,reconstruction_id,feature_ordinal,decision,facility_type,label,node_id`,[rec,ordinal,decision,approved?type:null,approved?label:null,node,actor,String(body.reason||'관리자가 시설 표식을 실제 확인').slice(0,500)]);
  const r=result.rows[0];await c.query(`insert into campus_flow.audit_events(actor_id,action,target_type,target_id,risk_level,approval_required,after_state,reason) values((select id from campus_flow.admin_principals where id=$1),'LOCAL_FLOOR_FACILITY_REVIEW','floor_reconstruction',$2,'HIGH',true,$3::jsonb,'Local facility review')`,[actor,rec,JSON.stringify(r)]);return r;
}
