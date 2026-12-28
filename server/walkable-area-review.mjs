const err=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const uuid=v=>{if(typeof v!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v))throw err('영역/포털 식별자 오류');return v;};
function polygon(v){if(!Array.isArray(v)||!v.length||v.reduce((n,r)=>n+(Array.isArray(r)?r.length:129),0)>128||v.some(r=>!Array.isArray(r)||r.length<4||r.some(p=>!Array.isArray(p)||p.length!==2||!p.every(x=>Number.isFinite(x)&&x>=0&&x<=20000))||r[0][0]!==r.at(-1)[0]||r[0][1]!==r.at(-1)[1]))throw err('닫힌 외곽 및 선택적 장애물 구멍 좌표 배열 필요 (최대 128점)');return {type:'Polygon',coordinates:v};}
export async function walkableAreaCommand(pool,actor,body,authenticated=false){
 const c=await pool.connect();try{await c.query('begin');const r=await walkableAreaInTransaction(c,actor,body,authenticated);await c.query('commit');return r;}catch(e){await c.query('rollback').catch(()=>{});if(['23514','23503','23502','22023','XX000'].includes(e.code))throw err('영역 형상·원천·포털·축척 확인 필요',409);throw e;}finally{c.release();}
}
export async function walkableAreaInTransaction(c,actor,body,authenticated=false,options={}){
 if(body.confirmReviewedArea!==true)throw err('실제 보행 가능 영역과 장애물, 안전 여유폭을 확인해야 합니다.');
 if(authenticated){const a=await c.query("select id from campus_flow.admin_principals where id=$1 and is_active and role in ('APPROVER','SUPER_ADMIN') for share",[actor]);if(!a.rowCount)throw err('현재 승인 권한 필요',403);}
  let id;
  if(body.action==='create_walkable_area'){
   const rec=uuid(body.reconstructionId),name=String(body.name||'').trim(),source=body.featureOrdinal==null?null:Number(body.featureOrdinal);
   if(!name||name.length>100||source!==null&&(!Number.isInteger(source)||source<0))throw err('영역 이름/원천 오류');
   if(!Array.isArray(body.portalNodeIds)||body.portalNodeIds.length<2||body.portalNodeIds.length>32)throw err('승인 출입 노드 2~32개 필요');const portals=[...new Set(body.portalNodeIds.map(uuid))];if(portals.length!==body.portalNodeIds.length)throw err('중복 포털');
   const row=(await c.query(`select s.id from campus_flow.spatial_scales s join campus_geo.floor_reconstructions r on r.id=s.reconstruction_id where r.id=$1 and r.is_active and r.status='APPROVED' and s.approved_at is not null and s.approved_by is not null order by s.version desc limit 1 for share of r,s`,[rec])).rows[0];if(!row)throw err('현재 승인 도면 및 실측 축척 필요',409);
   const geometry=body.rings?JSON.stringify(polygon(body.rings)):null;if(geometry===null&&source===null)throw err('검토된 영역 원천 또는 직접 그린 영역 필요');
   const result=await c.query(`insert into campus_geo.walkable_areas(reconstruction_id,scale_id,source_feature_ordinal,name,polygon,reviewed_by,reason) values($1,$2,$3,$4,coalesce(st_setsrid(st_geomfromgeojson($5::jsonb),0),(select geometry from campus_geo.floor_vector_features where reconstruction_id=$1 and ordinal=$3)),$6,$7) returning id`,[rec,row.id,source,name,geometry,actor,String(body.reason||'보행 가능 면과 여유폭 확인').slice(0,500)]);
   id=result.rows[0].id;await c.query('insert into campus_geo.walkable_area_portals(area_id,node_id) select $1,unnest($2::uuid[])',[id,portals]);
  }else if(body.action==='review_walkable_area'){id=uuid(body.areaId);const active=await c.query(`select r.id from campus_geo.walkable_areas a join campus_geo.floor_reconstructions r on r.id=a.reconstruction_id where a.id=$1 and r.is_active and r.status='APPROVED' for share of r`,[id]);if(!active.rowCount)throw err('현재 승인된 평면도의 영역만 상태 검토 가능',409);}else throw err('보행 영역 명령 오류');
  const state=body.action==='create_walkable_area'?(options.initialState??'OPEN'):body.state,congestion=Number(body.congestion??0);if(!['OPEN','CLOSED'].includes(state)||!(congestion>=0&&congestion<=1))throw err('영역 상태 또는 혼잡도 오류');
  const result=await c.query(`insert into campus_geo.walkable_area_reviews(area_id,state,congestion,reviewer_id,reason) values($1,$2,$3,$4,$5) returning area_id,state,congestion`,[id,state,congestion,actor,String(body.reason||'보행 영역 상태 확인').slice(0,500)]);
  await c.query(`insert into campus_flow.audit_events(actor_id,action,target_type,target_id,risk_level,approval_required,after_state,reason) values((select id from campus_flow.admin_principals where id=$1),'LOCAL_WALKABLE_AREA_REVIEW','walkable_area',$2,'HIGH',true,$3::jsonb,'Local approved navigation area')`,[actor,id,JSON.stringify(result.rows[0])]);return result.rows[0];
}
