import {apiRequest,getSession,localRoutes} from './admin-shell.js';
const $=id=>document.getElementById(id),status=$('firmware-status'),upload=$('upload'),form=$('firmware-form');
let authorized=false,busy=false;
const message=(value,state='')=>{status.textContent=value;status.dataset.state=state;};
const formatDate=v=>v&&Number.isFinite(new Date(v).getTime())?new Date(v).toLocaleString('ko-KR'):'—';
function render(data){
 const el=$('history-list');el.replaceChildren();
 for(const entry of data.firmware){
  const tr=document.createElement('tr');
  for(const [i,value] of [entry.version,entry.description||'—',Number(entry.size_bytes).toLocaleString('ko-KR')+' B',entry.sha256,formatDate(entry.created_at),entry.state==='STAGED'?'로컬 보관':entry.state].entries()){
   const td=document.createElement('td');td.textContent=String(value??'—');if(i===3)td.className='hash';tr.append(td);
  }el.append(tr);
 }
 if(!data.firmware.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=6;td.textContent='등록된 펌웨어가 없습니다.';tr.append(td);el.append(tr);}
}
async function history(){render(await apiRequest('/api/local/operations'));}
function setBusy(value){busy=value;upload.disabled=!authorized||busy;$('refresh').disabled=busy;}
async function init(){setBusy(true);try{const user=await getSession();if(!user?.is_active||!['admin','superadmin'].includes(user.role)){location.replace(localRoutes.login);return;}
 await history();authorized=true;message('이력 조회 완료','success');
 }catch(e){message('이력 조회 실패: '+e.message,'error');}finally{setBusy(false);}}
form.addEventListener('submit',async(e)=>{
 e.preventDefault();if(busy||!authorized)return;const file=$('firmware-file').files[0],version=$('version-input').value.trim(),description=$('desc-input').value;
 if(!file||!file.name.toLowerCase().endsWith('.bin')||file.size===0||file.size>16*1024*1024||!version){message('유효한 .bin 파일(1 B~16 MiB)과 버전을 입력하세요.','error');return;}
 setBusy(true);message('SHA-256 계산 및 로컬 전송 중…');let registered=false;
 try{const bytes=await file.arrayBuffer();const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
  const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('파일 읽기 실패'));reader.readAsDataURL(file);});
  const result=await apiRequest('/api/local/operations',{action:'stage_firmware',version,description,sha256:digest,base64});
  if(result.state!=='STAGED'||result.sha256!==digest||Number(result.size_bytes)!==file.size)throw Error('등록 응답의 무결성 계약 불일치');
  registered=true;form.reset();await history();message('등록 완료: '+result.version+' · SHA-256 검증 일치 · 로컬 보관(STAGED)','success');
 }catch(error){message(registered?'파일 등록은 완료되었으나 이력 갱신 실패: '+error.message:'등록 실패: '+error.message,'error');}
 finally{setBusy(false);}
});
$('refresh').addEventListener('click',()=>void init());void init();
