const $=id=>document.getElementById(id);
let records=[],mode='structure',zoom=1,current=null,detailRequest=0;
const statusNames={HOLD:'보류 · 품질 보완 필요',REVIEW_REQUIRED:'검토 대기',APPROVED:'승인',REJECTED:'거절'};
function fill(el,values,label,key,preferred){const value=preferred??el.value;el.replaceChildren(...values.map(x=>new Option(label(x),key(x))));if(values.some(x=>key(x)===value))el.value=value;}
function unique(rows,key){return [...new Map(rows.map(r=>[key(r),r])).values()];}
function selectBuilding(preferred){const buildings=unique(records,r=>r.building_id);fill($('building'),buildings,r=>r.building_name,r=>r.building_id,preferred);}
function selectFloor(preferred){const floors=unique(records.filter(r=>r.building_id===$('building').value),r=>r.floor_id);fill($('floor'),floors,r=>r.floor_label,r=>r.floor_id,preferred);}
function selectRevision(preferred){const options=records.filter(r=>r.floor_id===$('floor').value);fill($('revision'),options,r=>'원본 v'+r.plan_version+' · 재도면 v'+r.version+' · '+(statusNames[r.status]||r.status),r=>r.id,preferred);if(!preferred){const active=options.find(x=>x.is_active);if(active)$('revision').value=active.id;}}
function fit(){zoom=1;$('stage').classList.remove('zoomed');$('stage').scrollTo(0,0);$('stage').style.removeProperty('--zoom-width');}
function adjust(delta){zoom=Math.min(3,Math.max(1,zoom+delta));if(zoom===1)return fit();$('stage').classList.add('zoomed');$('stage').style.setProperty('--zoom-width',zoom*100+'%');}
function setMode(next){mode=next;for(const m of ['structure','graph'])$(m).setAttribute('aria-pressed',String(m===mode));if(current)$('drawing').src='/api/local/indoor/redraw/'+encodeURIComponent(current.id)+'?view='+mode;}
async function fetchJson(url){const r=await fetch(url,{cache:'no-store'});if(r.status===401){location.href='/html/admin/admin_login.html';throw Error('관리자 로그인 필요');}if(!r.ok)throw Error('재도면 검토 자료 조회 실패');return r.json();}
async function render(){
 const token=++detailRequest;current=records.find(x=>x.id===$('revision').value)||null;fit();$('rooms').replaceChildren();const box=$('quality');box.classList.remove('approved');box.replaceChildren();
 if(!current){box.textContent='등록된 재도면이 없습니다.';$('drawing').hidden=true;$('empty').hidden=false;return;}
 const name=current.building_name+' · '+current.floor_label;$('title').textContent=name;$('meta').textContent='원본 v'+current.plan_version+' / 재도면 v'+current.version+' · 벡터 이미지';
 $('dimensions').textContent=current.width+' × '+current.height+' px';$('drawing').alt=name+' 벡터 재도면';$('drawing').hidden=false;$('empty').hidden=true;setMode(mode);
 const head=document.createElement('strong');head.textContent=statusNames[current.status]||current.status;box.append(head);
 if(current.status==='APPROVED'&&current.is_active)box.classList.add('approved');
 const hint=document.createElement('span');hint.textContent=current.status==='APPROVED'&&current.is_active?'도면 승인 상태 · 경로 승인과 별개':'공개 길찾기에 반영하지 않은 검토 도면';box.append(hint);
 try{const detail=await fetchJson('/api/local/indoor/preview/'+encodeURIComponent(current.id));if(token!==detailRequest)return;
  for(const rr of detail.rooms){const li=document.createElement('li');li.textContent=rr.reviewed_label||(rr.candidate_label+'?');if(!rr.reviewed_label)li.classList.add('candidate');$('rooms').append(li);}
  if(!detail.rooms.length)$('rooms').textContent='호실명 확인 필요';
  const reasons=detail.quality?.resubmitReasons||[];if(reasons.length){const ul=document.createElement('div');for(const reason of reasons){const p=document.createElement('p');p.textContent=reason.message||String(reason);ul.append(p);}box.append(ul);}
  $('view-note').textContent='검토용 · 자동 노드 '+detail.node_count+' / 엣지 '+detail.edge_count+' · 실제 통행 및 축척 별도 확인';
 }catch(error){if(token===detailRequest)box.append(document.createTextNode(' · '+error.message));}
}
$('building').onchange=()=>{selectFloor();selectRevision();void render();};$('floor').onchange=()=>{selectRevision();void render();};$('revision').onchange=render;
$('structure').onclick=()=>setMode('structure');$('graph').onclick=()=>setMode('graph');$('fit').onclick=fit;$('plus').onclick=()=>adjust(.5);$('minus').onclick=()=>adjust(-.5);
$('drawing').onerror=()=>{$('drawing').hidden=true;$('empty').hidden=false;$('empty').textContent='선택한 재도면을 불러오지 못했습니다.';};
try{records=(await fetchJson('/api/local/indoor/preview')).records;const requested=new URLSearchParams(location.search).get('reconstruction'),selected=records.find(r=>r.id===requested);selectBuilding(selected?.building_id);selectFloor(selected?.floor_id);selectRevision(selected?.id);await render();}catch(error){$('quality').textContent=error.message;}
