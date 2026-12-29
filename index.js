// Landing works even on a downloaded file: explain the required HTTP launch
// instead of presenting a blank broken map or making a false DB-ready claim.
const get=id=>document.getElementById(id);
const chip=(id,value,kind='neutral')=>{const el=get(id);el.textContent=value;el.className='chip '+kind;};
function directFile(){return location.protocol==='file:';}
async function status(){
 if(directFile()){
  chip('map-state','실행 필요','warning');chip('database-state','미연결','warning');chip('administrator-state','미확인');get('runtime-message').textContent='파일을 직접 열면 브라우저가 지도 모듈과 데이터 로드를 제한합니다. 프로젝트 폴더의 start-campus.cmd 또는 start-campus.sh를 실행하세요.';
  document.querySelectorAll('[data-local-entry]').forEach(a=>a.setAttribute('aria-disabled','true'));return;
 }
 chip('map-state','참고 지도');
 try{const response=await fetch('/api/campus/runtime',{cache:'no-store'});if(!response.ok)throw Error('local API unavailable');const d=await response.json();if(d.mode!=='LOCAL_NODE')throw Error('runtime contract');const ready=d.database==='READY';chip('database-state',ready?'연결됨':d.database==='SCHEMA_REQUIRED'?'스키마 확인 필요':'미연결',ready?'':'warning');chip('administrator-state',d.administrator==='READY'?'준비 완료':d.administrator==='BOOTSTRAP_REQUIRED'?'초기 등록 필요':'미확인',d.administrator==='READY'?'':'warning');get('runtime-message').textContent=d.message;}
 catch{chip('database-state','미연결','warning');chip('administrator-state','미연동');get('runtime-message').textContent='공개 참고 지도 모드입니다. 관리자 기능은 로컬 서버와 DB를 시작해야 합니다.';}
}
get('refresh-status').addEventListener('click',status);document.querySelectorAll('[data-local-entry]').forEach(a=>a.addEventListener('click',e=>{if(directFile()){e.preventDefault();get('setup-guide').scrollIntoView({block:'center'});}}));void status();
