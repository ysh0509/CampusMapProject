const err=(m,statusCode=400)=>Object.assign(new Error(m),{statusCode});
const CAMPUS='10000000-0000-0000-0000-000000000001';
const uid=v=>{if(typeof v!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v))throw err('구역 식별자 오류');return v;};
export async function listConstructionZones(pool){return (await pool.query(`select z.id,z.name,st_asgeojson(z.geometry)::jsonb geometry,z.source_ref,r.state,r.effective_from,r.effective_until,exists(select 1 from campus_ops.current_construction_zones c where c.id=z.id) active from campus_ops.construction_zones z left join lateral(select * from campus_ops.construction_zone_reviews v where v.zone_id=z.id order by v.id desc limit 1)r on true where z.campus_id=$1 order by z.created_at desc`,[CAMPUS])).rows;}
function geometry(rings){if(!Array.isArray(rings)||!rings.length||rings.reduce((n,r)=>n+(Array.isArray(r)?r.length:129),0)>128||rings.some(r=>!Array.isArray(r)||r.length<4||r.some(p=>!Array.isArray(p)||p.length!==2||p.some(v=>typeof v!=='number'||!Number.isFinite(v))||p[0]<126.98||p[0]>127.02||p[1]<37.54||p[1]>37.58)||JSON.stringify(r[0])!==JSON.stringify(r.at(-1))))throw err('실제 공사 구역의 닫힌 경위도 다각형 필요');return JSON.stringify({type:'Polygon',coordinates:rings});}
export async function constructionZoneCommand(pool,actor,body,authenticated=false){
 if(body.confirmObserved!==true)throw err('실제 통행 제한 범위와 상태 확인 필요');const reason=String(body.reason||'').trim().slice(0,500);if(!reason)throw err('통행 제한 근거 필요');
 const c=await pool.connect();try{await c.query('begin');
 if(authenticated){const a=await c.query("select id from campus_flow.admin_principals where id=$1 and is_active and role in ('APPROVER','SUPER_ADMIN') for share",[actor]);if(!a.rowCount)throw err('현재 검토 권한 필요',403);}
 let id,state;
 if(body.action==='create_zone'){
  const name=String(body.name||'').trim();if(!name||name.length>120)throw err('공사 구역 이름 필요');const g=geometry(body.rings);
  const r=await c.query(`insert into campus_ops.construction_zones(campus_id,name,geometry,source_ref,created_by) select $1,$2,st_multi(st_setsrid(st_geomfromgeojson($3),4326)),$4::jsonb,$5 where st_isvalid(st_setsrid(st_geomfromgeojson($3),4326)) returning id`,[CAMPUS,name,g,JSON.stringify({source:'OPERATOR_CONFIRMED',reason}),actor]);if(!r.rowCount)throw err('공사 구역 형상 유효성 오류',409);id=r.rows[0].id;state='CLOSED';
 }else if(body.action==='review_zone'){id=uid(body.zoneId);state=body.state;if(!['OPEN','CLOSED'].includes(state))throw err('통행 상태 오류');if(!(await c.query('select 1 from campus_ops.construction_zones where id=$1 and campus_id=$2',[id,CAMPUS])).rowCount)throw err('구역 없음',404);}
 else throw err('공사 구역 명령 오류');
 const until=body.effectiveUntil?new Date(body.effectiveUntil):null;if(until&&(!Number.isFinite(until.valueOf())||until<=new Date()))throw err('유효 종료시각 오류');
 const r=(await c.query(`insert into campus_ops.construction_zone_reviews(zone_id,state,effective_until,reviewer_id,reason) values($1,$2,$3,$4,$5) returning zone_id,state,effective_from,effective_until`,[id,state,until,actor,reason])).rows[0];
 await c.query(`insert into campus_flow.audit_events(actor_id,action,target_type,target_id,risk_level,approval_required,after_state,reason) values((select id from campus_flow.admin_principals where id=$1),'LOCAL_CONSTRUCTION_ZONE_REVIEW','construction_zone',$2,'HIGH',true,$3::jsonb,$4)`,[actor,id,JSON.stringify(r),reason]);await c.query('commit');return r;
 }catch(e){await c.query('rollback').catch(()=>{});if(e.code==='23514')throw err('공사 구역 형상·기간 오류',409);throw e;}finally{c.release();}
}
