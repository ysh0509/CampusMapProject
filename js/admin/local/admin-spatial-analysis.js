import {apiRequest,getSession,localRoutes} from './admin-shell.js';
const $=id=>document.getElementById(id),root='/api/local/vision/';
const labels=['좌상단','우상단','우하단','좌하단'];
const inputs=['space-width','space-height','output-width','output-height','confidence'];
const form=$('calibration-form'),save=$('save-config'),overlay=$('calibration-overlay');
const inflight=new Map();
let points=[],frameSize=[0,0],connected=false,live=false,dirty=false,saving=false,checking=false,streamTimer,healthTimer,stopped=false,revision=0;
function message(text,state=''){const el=$('message');el.textContent=text;el.dataset.state=state;}
function sync(){
 save.disabled=!connected||saving||![0,4].includes(points.length)||(points.length===4&&!live);
 $('reset-points').disabled=!connected||saving;
 inputs.forEach(id=>$(id).disabled=!connected||saving);
 $('source-stage').dataset.selectable=String(live&&!saving&&points.length<4&&!$('source-stream').hidden);
}
function renderPoints(){
 $('point-list').replaceChildren(...labels.map((name,i)=>{const li=document.createElement('li');li.textContent=name+': '+(points[i]?points[i].map(n=>Math.round(n)).join(', '):'—');return li;}));
 overlay.replaceChildren();const [w,h]=frameSize;
 if(w&&h){overlay.setAttribute('viewBox',`0 0 ${w} ${h}`);
  if(points.length>1){const path=document.createElementNS('http://www.w3.org/2000/svg','polyline');path.setAttribute('points',[...points,...(points.length===4?[points[0]]:[])].map(p=>p.join(',')).join(' '));path.setAttribute('stroke','#1c947b');path.setAttribute('fill','none');path.setAttribute('stroke-width','4');overlay.append(path);}
  points.forEach((p,i)=>{const c=document.createElementNS('http://www.w3.org/2000/svg','circle');c.setAttribute('cx',p[0]);c.setAttribute('cy',p[1]);c.setAttribute('r',Math.max(4,w/140));c.setAttribute('fill','#176b63');c.setAttribute('stroke','#fff');c.setAttribute('stroke-width','2');overlay.append(c);});
 }
 $('point-guide').textContent=live?(points.length===4?'4점 선택 완료':'다음 지점: '+labels[points.length]):'최신 원본 영상이 있을 때만 보정점을 선택할 수 있습니다.';
 sync();
}
function clearFrames(){for(const view of ['source','topview']){const img=$(view+'-stream');clearTimeout(inflight.get(view));inflight.delete(view);img.onload=img.onerror=null;img.hidden=true;img.removeAttribute('src');$(view+'-placeholder').hidden=false;}}
function render(data){
 connected=true;const nextLive=data.camera_online===true&&data.analysis_active===true;if(live&&!nextLive)revision++;live=nextLive;
 $('service-state').textContent=live?'공간분석 서비스 연결 · 최신 프레임 수신':'서비스 연결 · 카메라 미연결 또는 최신 프레임 없음';
 $('camera-state').textContent=live?'프레임 수신':'미연결';
 $('people-count').textContent=live&&data.people_count!==null?String(data.people_count):'—';
 $('fps').textContent=live&&data.fps!==null?String(data.fps):'—';
 $('calibration-state').textContent=data.depth_active&&live?'깊이 자동 좌표':data.calibrated?'4점 설정':'미보정';
 const old=frameSize;frameSize=live?data.frame_size:[0,0];
 $('frame-size').textContent=live?frameSize.join(' × '):'—';
 if(!dirty&&!saving){const c=data.config;points=c.source_points.map(p=>p.slice());$('space-width').value=c.space_width_m;$('space-height').value=c.space_height_m;$('output-width').value=c.output_width;$('output-height').value=c.output_height;$('confidence').value=c.confidence;}
 if(old.every(Boolean)&&frameSize.every(Boolean)&&(old[0]!==frameSize[0]||old[1]!==frameSize[1])){revision++;clearFrames();points=[];dirty=true;message('입력 해상도가 변경되어 선택점을 초기화했습니다.','error');}
 if(!dirty&&live&&!data.calibrated&&points.length===4){points=[];dirty=true;message('기존 보정점은 현재 입력 해상도에 적용되지 않아 새로 지정해야 합니다.','error');}
 if(!live)clearFrames();renderPoints();
}
function offline(text){
 connected=false;live=false;frameSize=[0,0];revision++;clearFrames();
 $('service-state').textContent='공간분석 서비스 미연결 · '+text;$('camera-state').textContent='미확인';
 for(const id of ['people-count','fps','calibration-state','frame-size'])$(id).textContent='—';renderPoints();
}
function showImage(view,id){
 if(inflight.has(view))return;
 const img=$(view+'-stream'),placeholder=$(view+'-placeholder');
 function done(){clearTimeout(inflight.get(view));inflight.delete(view);img.onload=img.onerror=null;}
 img.onload=()=>{done();if(stopped||!live||id!==revision)return;img.hidden=false;placeholder.hidden=true;sync();};
 img.onerror=()=>{done();if(id!==revision)return;img.hidden=true;placeholder.hidden=false;sync();};
 inflight.set(view,setTimeout(()=>{done();img.hidden=true;placeholder.hidden=false;img.removeAttribute('src');sync();},3500));
 img.src=root+view+'?t='+Date.now();
}
function streamTick(){if(stopped)return;if(live&&!document.hidden&&!saving){showImage('source',revision);showImage('topview',revision);}streamTimer=setTimeout(streamTick,700);}
async function health(){
 if(checking||stopped||saving)return;checking=true;$('reconnect').disabled=true;
 try{render(await apiRequest(root+'health'));}catch(e){offline(e.message);}
 finally{checking=false;$('reconnect').disabled=false;}
}
function healthTick(){if(stopped)return;if(!document.hidden)void health();healthTimer=setTimeout(healthTick,1800);}
$('source-stage').addEventListener('click',e=>{
 if(!live||saving||points.length>=4||$('source-stream').hidden)return;
 const r=$('source-stage').getBoundingClientRect(),[w,h]=frameSize,scale=Math.min(r.width/w,r.height/h),x=(e.clientX-r.left-(r.width-w*scale)/2)/scale,y=(e.clientY-r.top-(r.height-h*scale)/2)/scale;
 if(x<0||y<0||x>=w||y>=h)return;
 points.push([Math.round(x*100)/100,Math.round(y*100)/100]);dirty=true;renderPoints();
});
$('reset-points').onclick=()=>{if(!connected)return;points=[];dirty=true;renderPoints();message('초기화 후 저장하면 서버 보정 설정이 변경됩니다.');};
form.addEventListener('input',()=>dirty=true);
form.addEventListener('submit',async e=>{
 e.preventDefault();if(save.disabled)return;saving=true;sync();
 try{const data=await apiRequest(root+'calibration',{confidence:Number($('confidence').value),output_width:Number($('output-width').value),output_height:Number($('output-height').value),space_width_m:Number($('space-width').value),space_height_m:Number($('space-height').value),source_points:points});
  dirty=false;saving=false;render(data);message('로컬 분석 서비스에 보정 설정 저장 완료','success');}
 catch(error){message('보정 저장 실패: '+error.message,'error');}
 finally{saving=false;sync();}
});
$('reconnect').onclick=()=>void health();
window.addEventListener('pagehide',()=>{stopped=true;revision++;clearTimeout(streamTimer);clearTimeout(healthTimer);clearFrames();},{once:true});
(async()=>{sync();try{const user=await getSession();if(!user?.is_active||!['admin','superadmin'].includes(user.role)){location.replace(localRoutes.login);return;}await health();streamTick();healthTick();}catch(e){offline(e.message);}})();
