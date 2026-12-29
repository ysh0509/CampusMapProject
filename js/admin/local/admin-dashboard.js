import {getSession,apiRequest,localRoutes} from './admin-shell.js';
import {loadCampusSnapshot} from '../../campus/local-data.js';
import {getRuntimeStatus,describeRuntime} from './runtime-status.js';
import {analyzeDashboard} from './dashboard-analysis.js';
const $=id=>document.getElementById(id);
const formatTime=v=>v&&Number.isFinite(new Date(v).getTime())?new Date(v).toLocaleString('ko-KR'):'—';
const table=(id,data,empty)=>{const el=$(id);el.replaceChildren();for(const entries of data){const tr=document.createElement('tr');for(const value of entries){const td=document.createElement('td');td.textContent=String(value??'—');tr.append(td);}el.append(tr);}if(!data.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=4;td.textContent=empty;tr.append(td);el.append(tr);}};
function tags(id,entries){const el=$(id);el.replaceChildren(...entries.map(value=>{const span=document.createElement('span');span.className='tag';span.textContent=value;return span;}));}
function issues(id,entries,empty){const el=$(id);const max=80;el.replaceChildren(...entries.slice(0,max).map(issue=>{const div=document.createElement('div');div.className='issue';div.dataset.kind=issue.kind;div.textContent=issue.text;return div;}));if(!entries.length)el.textContent=empty;else if(entries.length>max){const p=document.createElement('p');p.textContent='전체 '+entries.length+'건 중 '+max+'건 표시';el.append(p);}}
function mapRender(snapshot){
 const t=snapshot.tables;
 for(const [id,key] of Object.entries({'building-count':'buildings','floor-count':'floors','outdoor-node-count':'outdoor_nodes','outdoor-edge-count':'outdoor_edges','indoor-node-count':'indoor_nodes','indoor-edge-count':'indoor_edges','transfer-edge-count':'transfer_edges'}))$(id).textContent=Array.isArray(t[key])?String(t[key].length):'—';
 const result=analyzeDashboard(t);
 tags('integrity-summary',['무결성 오류 '+result.errors.length,'검토 주의 '+result.warnings.length]);
 const anyNodes=(t.outdoor_nodes?.length||0)+(t.indoor_nodes?.length||0);
 issues('data-issues',[...result.errors,...result.warnings],anyNodes?'현재 공개 그래프에서 검사한 항목의 오류·고립 노드 없음':'승인된 노드·엣지가 없습니다. 경로의 건전성을 아직 판단할 수 없습니다.');
 tags('path-summary',['검증 고도 '+result.reviewedElevation,'추정/미검증 고도 '+result.estimatedElevation,'고도 누락 '+result.unknownElevation,'경사 미확인 '+result.unknownGrade,'급경사 '+result.steep]);
 issues('path-analysis',result.pathWarnings,t.outdoor_edges?.length?'현재 검사 항목에 개별 주의 사항 없음':'승인된 실외 경로가 없어 경사·경로 형상 분석을 제공하지 않습니다.');
}
function operationsRender(data){
 tags('device-summary',['하드웨어 '+data.hardware.length,'카메라 '+data.cameras.length,'매핑 '+data.mappings.length]);
 $('transport-state').textContent=data.deviceTransport==='NOT_CONNECTED'?'실장치 미연동 · 로컬 설정·수동 관측만 표시':'전송 상태 '+String(data.deviceTransport??'미확인');
 table('observations',data.occupancy.slice(0,10).map(x=>[x.camera_key,x.people_count, x.occupancy_ratio==null?'—':(Number(x.occupancy_ratio)*100).toFixed(1)+'%',formatTime(x.observed_at)]),'관측 기록 없음');
 $('log-summary').textContent='최신 최대 100건 중 '+data.logs.length+'건 조회';
 table('device-logs',data.logs.slice(0,10).map(x=>[x.hardware_key,x.level,x.message,formatTime(x.observed_at)]),'장치 로그 없음');
 table('firmware-summary',data.firmware.slice(0,10).map(x=>[x.version,x.state==='STAGED'?'로컬 보관':x.state,formatTime(x.created_at)]),'등록 파일 없음');
}
async function recentAudit(){
 // The table detail endpoint orders append-only audit identity ascending.
 // Fetch a bounded tail, not arbitrary mutation/history payloads.
 const first=await apiRequest('/api/local/tables/audit_events?limit=1&offset=0');
 const total=Number(first.pagination?.total);
 if(!Number.isSafeInteger(total)||total<0)throw Error('감사 기록 페이지 정보 오류');
 if(total<=1)return first.rows;
 const tail=await apiRequest('/api/local/tables/audit_events?limit=10&offset='+Math.max(0,total-10));
 return tail.rows.slice().reverse();
}
function clearMap(){
 for(const id of ['building-count','floor-count','outdoor-node-count','outdoor-edge-count','indoor-node-count','indoor-edge-count','transfer-edge-count'])$(id).textContent='—';
 tags('integrity-summary',[]);tags('path-summary',[]);
 issues('data-issues',[],'지도 데이터 조회 실패');issues('path-analysis',[],'지도 데이터 조회 실패');
}
function clearOperations(){
 tags('device-summary',[]);$('transport-state').textContent='장치 데이터 조회 실패 · 상태 미확인';$('log-summary').textContent='조회 실패';
 for(const id of ['observations','device-logs','firmware-summary'])table(id,[],'운영 데이터 조회 실패');
}
let busy=false;
async function refresh(){
 if(busy)return;busy=true;$('refresh').disabled=true;$('dashboard-status').dataset.state='';$('dashboard-status').textContent='실제 데이터 조회 중…';
 try{
  try{$('runtime-status').textContent=describeRuntime(await getRuntimeStatus());}
  catch{$('runtime-status').textContent='실행 상태 진단을 조회하지 못했습니다. 데이터 상태는 별도로 확인합니다.';}
  const user=await getSession();
  if(!user?.is_active||!['admin','superadmin'].includes(user.role)){location.replace(localRoutes.login);return;}
  const jobs=[
   ['지도',loadCampusSnapshot({force:true}),mapRender,clearMap],
   ['운영',apiRequest('/api/local/operations'),operationsRender,clearOperations],
   ['감사 기록',recentAudit(),data=>table('audit-logs',data.map(x=>[x.action,x.target_type,formatTime(x.occurred_at)]),'감사 기록 없음'),()=>table('audit-logs',[],'감사 기록 조회 실패')]
  ];
  const results=await Promise.allSettled(jobs.map(async ([,request,render])=>render(await request)));
  const errors=results.flatMap((r,i)=>{if(r.status!=='rejected')return [];jobs[i][3]();return [jobs[i][0]+': '+r.reason.message];});
  $('dashboard-status').textContent=errors.length?'일부 조회 실패 · '+errors.join(' / '):'조회 완료 · '+new Date().toLocaleString('ko-KR')+' · 현재 로컬 DB';
  $('dashboard-status').dataset.state=errors.length?'error':'success';
 }catch(e){$('dashboard-status').textContent=e.message;$('dashboard-status').dataset.state='error';}
 finally{busy=false;$('refresh').disabled=false;}
}
$('refresh').addEventListener('click',refresh);void refresh();
