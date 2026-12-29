// Non-mutating loopback diagnostics for the landing/login screens. No database
// name, host, password, principal identity or raw SQL error crosses the API.
const requiredRelations=['campus_flow.buildings','campus_flow.routing_nodes','campus_flow.routing_edges','campus_flow.admin_principals','campus_auth.credentials','campus_ops.map_revision','campus_ops.hardware','campus_ops.firmware_artifacts','campus_geo.floor_reconstructions','campus_geo.outdoor_walkable_areas'];
const result=(database,administrator,message)=>({mode:'LOCAL_NODE',database,administrator,message});
export async function localRuntimeStatus(pool,{passwordConfigured=false}={}){
 try{
  const check=await pool.query('select name,to_regclass(name) is not null as present from unnest($1::text[]) as name',[requiredRelations]);
  if(check.rows.length!==requiredRelations.length||check.rows.some(row=>!row.present))return result('SCHEMA_REQUIRED','UNKNOWN','로컬 DB에 연결됐지만 캠퍼스맵 스키마가 부족합니다. 기존 DB라면 백업 후 검사·업그레이드하세요.');
  const {rows}=await pool.query("select exists(select 1 from campus_flow.admin_principals p join campus_auth.credentials c on c.principal_id=p.id where p.is_active and p.role='SUPER_ADMIN') as ready");
  return rows[0]?.ready?result('READY','READY','로컬 DB 및 관리자 계정 준비 완료'):result('READY','BOOTSTRAP_REQUIRED','로컬 DB 준비 완료. npm run local:admin:bootstrap으로 최초 관리자 계정을 생성하세요.');
 }catch(error){
  if(['3D000','42P01','42703'].includes(error?.code))return result('SCHEMA_REQUIRED','UNKNOWN','데이터베이스 또는 스키마가 준비되지 않았습니다. 기존 데이터는 유지하고 초기화 절차를 확인하세요.');
  if(!passwordConfigured)return result('SETUP_REQUIRED','UNKNOWN','로컬 DB 연결 설정이 없습니다. 지도만 보거나 npm run local:setup:docker로 관리자 환경을 준비하세요.');
  return result('UNREACHABLE','UNKNOWN','로컬 DB에 연결할 수 없습니다. DB 기동 상태, 포트와 접속 설정을 확인한 뒤 다시 시도하세요.');
 }
}
