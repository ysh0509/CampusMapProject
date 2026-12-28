const CAMPUS='10000000-0000-0000-0000-000000000001';
const fail=(message,statusCode=400)=>Object.assign(Error(message),{statusCode});
const uuid=v=>{if(typeof v!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v))throw fail('영역·포털 식별자 오류');return v;};
function polygon(rings){
 if(!Array.isArray(rings)||!rings.length||rings.reduce((n,r)=>n+(Array.isArray(r)?r.length:129),0)>128||rings.some(r=>!Array.isArray(r)||r.length<4||r.some(p=>!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||p[0]<126.98||p[0]>127.02||p[1]<37.54||p[1]>37.58)||r[0][0]!==r.at(-1)[0]||r[0][1]!==r.at(-1)[1]))throw fail('교내 닫힌 경위도 외곽 및 장애물 구멍 좌표 필요 (128점 이하)');
 return {type:'Polygon',coordinates:rings};
}
export async function listOutdoorWalkableAreas(pool){
 const r=await pool.query(`select a.id,a.service_area_id,a.name,st_asgeojson(a.polygon)::jsonb polygon,r.state,r.congestion,(select jsonb_agg(jsonb_build_object('id',n.id,'name',n.name,'point',st_asgeojson(n.position)::jsonb->'coordinates') order by n.id) from campus_geo.outdoor_walkable_area_portals p join campus_flow.routing_nodes n on n.id=p.node_id where p.area_id=a.id) portals from campus_geo.outdoor_walkable_areas a join campus_geo.current_outdoor_walkable_area_reviews r on r.area_id=a.id where a.campus_id=$1 order by a.created_at desc`,[CAMPUS]);
 const nodes=await pool.query(`select id,service_area_id,name,st_asgeojson(position)::jsonb->'coordinates' point from campus_flow.routing_nodes where campus_id=$1 and scope='OUTDOOR' and is_active and approved_at is not null and approved_by is not null order by name,id`,[CAMPUS]);
 return {areas:r.rows,portals:nodes.rows};
}
export async function outdoorWalkableAreaCommand(pool,actor,body,authenticated=false){
 const reason=String(body.reason||'').trim(),congestion=Number(body.congestion??0);
 if(body.confirmReviewedArea!==true||!reason||reason.length>500||!Number.isFinite(congestion)||congestion<0||congestion>1)throw fail('실제 보행 영역·장애물·통행 근거의 명시 확인 필요');
 const c=await pool.connect();try{await c.query('begin');
 if(authenticated){const a=await c.query("select id from campus_flow.admin_principals where id=$1 and is_active and role in ('APPROVER','SUPER_ADMIN') for share",[actor]);if(!a.rowCount)throw fail('현재 승인 권한 필요',403);}
 await c.query('select pg_advisory_xact_lock(hashtext($1))',['outdoor-walkable:'+CAMPUS]);
 let id,state;
 if(body.action==='create_outdoor_walkable_area'){
  const scope=uuid(body.serviceAreaId),name=String(body.name||'').trim(),geom=polygon(body.rings);
  if(!name||name.length>100||!Array.isArray(body.portalNodeIds)||body.portalNodeIds.length<2||body.portalNodeIds.length>32||new Set(body.portalNodeIds).size!==body.portalNodeIds.length)throw fail('영역 이름과 서로 다른 승인된 포털 2~32개 필요');
  const portals=body.portalNodeIds.map(uuid);
  const row=(await c.query(`insert into campus_geo.outdoor_walkable_areas(campus_id,service_area_id,name,polygon,reviewed_by,reason) select $1,$2,$3,st_setsrid(st_geomfromgeojson($4),4326),$5,$6 where st_isvalid(st_setsrid(st_geomfromgeojson($4),4326)) returning id`,[CAMPUS,scope,name,JSON.stringify(geom),actor,reason])).rows[0];
  if(!row)throw fail('보행 영역 형상 오류',409);id=row.id;
  await c.query('insert into campus_geo.outdoor_walkable_area_portals(area_id,node_id) select $1,unnest($2::uuid[])',[id,portals]);state='OPEN';
 }else if(body.action==='review_outdoor_walkable_area'){
  id=uuid(body.areaId);state=body.state;if(!['OPEN','CLOSED'].includes(state))throw fail('영역 상태 오류');
  const row=(await c.query('select id from campus_geo.outdoor_walkable_areas where id=$1 and campus_id=$2 for share',[id,CAMPUS])).rows[0];if(!row)throw fail('보행 영역 없음',404);
 }else throw fail('실외 개방형 영역 명령 오류');
 const result=(await c.query(`insert into campus_geo.outdoor_walkable_area_reviews(area_id,state,congestion,reviewer_id,reason) values($1,$2,$3,$4,$5) returning area_id,state,congestion`,[id,state,congestion,actor,reason])).rows[0];
 await c.query(`insert into campus_flow.audit_events(actor_id,action,target_type,target_id,risk_level,approval_required,after_state,reason) values((select id from campus_flow.admin_principals where id=$1),'LOCAL_OUTDOOR_WALKABLE_AREA_REVIEW','outdoor_walkable_area',$2,'HIGH',true,$3::jsonb,$4)`,[actor,id,JSON.stringify(result),reason]);
 await c.query('commit');return result;
 }catch(e){await c.query('rollback').catch(()=>{});if(['23514','23503','23502','22023','XX000'].includes(e.code))throw fail('교내 범위·포털·중복 영역·보행 형상 확인 필요',409);throw e;}finally{c.release();}
}
