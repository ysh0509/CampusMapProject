import {staticRelease,campusAsset,releaseJson} from './runtime-mode.js';
import {validateTransitNetwork,findTransitRoute} from './transit-network.js';
const $=id=>document.getElementById(id);
const el=(tag,text,className)=>{const d=document.createElement(tag);if(text!=null)d.textContent=text;if(className)d.className=className;return d;};
const svg=(tag,attrs={})=>{const d=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))d.setAttribute(k,String(v));return d;};
const option=(v,t)=>{const d=el('option',t);d.value=v;return d;};
let data,network;
const form=$('plannerForm'),from=$('fromStation'),to=$('toStation'),fromLine=$('fromLine'),toLine=$('toLine'),status=$('transitStatus');
function badge(line,external=false){
 const d=el('span',null,'line-badge'+(external?' external':''));const color=network.lines.get(line)?.color;
 const dot=el('i');if(color)dot.style.setProperty('--line-color',color);d.append(dot,document.createTextNode((network.lines.get(line)?.name||line)+(external?' · 범위 밖':'')));return d;
}
function lineOptions(station,target){
 target.replaceChildren(option('','자동 선택'));for(const id of network.stations.get(station)?.lines||[])target.append(option(id,network.lines.get(id).name));
}
function fillStationOptions(target){
 for(const kind of ['core','transfer-connector']){
  const group=el('optgroup');group.label=kind==='core'?'3·4호선 대상역':'환승 연결역';
  for(const s of data.stations.filter(x=>x.kind===kind))group.append(option(s.id,s.name+' · '+s.lines.map(x=>x+'호선').join('/')));
  target.append(group);
 }
}
function stationRows(){
 const root=$('stationList');root.replaceChildren();
 const list=data.stations.slice().sort((a,b)=>Number(a.kind!=='core')-Number(b.kind!=='core')||a.name.localeCompare(b.name,'ko'));
 for(const s of list){
  const row=el('article',null,'station'),name=el('strong',s.name);name.append(el('small',s.kind==='core'?'대상역':'환승 연결역'));row.append(name);
  for(const line of s.lines)row.append(badge(line));for(const e of s.externalTransfers)row.append(badge(e.line,true));
  root.append(row);
 }
}
function renderMap(route=null){
 const map=$('transitMap');map.replaceChildren();const pts=data.stations.map(s=>s.coordinate);
 const lo=Math.min(...pts.map(p=>p[0])),hi=Math.max(...pts.map(p=>p[0])),south=Math.min(...pts.map(p=>p[1])),north=Math.max(...pts.map(p=>p[1]));
 // OSM stop coordinates are representative points, not track geometry.
 const proj=([lon,lat])=>[95+710*(lon-lo)/(hi-lo),55+530*(north-lat)/(north-south)];
 const pos=new Map(data.stations.map(s=>[s.id,proj(s.coordinate)]));
 const selected=new Set((route?.steps||[]).filter(x=>x.kind==='ride').map(x=>[x.line,...[x.from,x.to].sort()].join('|')));
 const activeStations=new Set((route?.steps||[]).flatMap(x=>x.kind==='ride'?[x.from,x.to]:[x.station]));
 if(route){activeStations.add(route.from);activeStations.add(route.to);}
 const group=svg('g',{'stroke-linecap':'round'});map.append(group);
 const pairCounts=new Map();for(const l of data.lines)for(let i=1;i<l.stationIds.length;i++){
  const a=l.stationIds[i-1],b=l.stationIds[i],k=[a,b].sort().join('|');if(!pairCounts.has(k))pairCounts.set(k,[]);pairCounts.get(k).push(l.id);
 }
 for(const l of data.lines)for(let i=1;i<l.stationIds.length;i++){
  const a=l.stationIds[i-1],b=l.stationIds[i],k=[a,b].sort().join('|'),pair=pairCounts.get(k),hit=selected.has([l.id,...[a,b].sort()].join('|'));
  let [x1,y1]=pos.get(a),[x2,y2]=pos.get(b);const norm=Math.hypot(x2-x1,y2-y1)||1,offset=(pair.indexOf(l.id)-(pair.length-1)/2)*8*(a<b?1:-1);
  const dx=-(y2-y1)*offset/norm,dy=(x2-x1)*offset/norm;x1+=dx;x2+=dx;y1+=dy;y2+=dy;
  const attrs={x1,y1,x2,y2,stroke:l.color,'stroke-width':hit?8:l.kind==='core'?6:3,opacity:route&&!hit ? .25 : 1};
  if(l.kind==='transfer-connector'&&!hit)attrs['stroke-dasharray']='7 5';
  group.append(svg('line',attrs));
 }
 // Label offsets for tightly grouped central stations. Offsets affect only text.
 const offsets={'충무로':[0,23],'을지로3가':[0,-13],'을지로4가':[0,-13],'동대문역사문화공원':[12,15],'시청':[-13,-7],'서울역':[-9,20],'회현':[0,20],'명동':[0,20],'청구':[9,16],'약수':[0,19],'종로3가':[0,-15],'종각':[0,-13],'종로5가':[0,-13],'신당':[13,-6],'동대문':[10,-12],'혜화':[0,-14],'옥수':[8,23],'안국':[0,-12]};
 for(const s of data.stations){
  const [x,y]=pos.get(s.id),isTransfer=s.lines.length+s.externalTransfers.length>1,hit=activeStations.has(s.id);
  const g=svg('g',{opacity:route&&!hit ? .5 : 1});const title=svg('title');title.textContent=s.name+' · '+[...s.lines.map(l=>network.lines.get(l).name),...s.externalTransfers.map(e=>e.line)].join(', ');g.append(title);
  if(hit)g.append(svg('circle',{cx:x,cy:y,r:12,fill:'#e2f1eb',stroke:'#246f61','stroke-width':1}));
  g.append(svg('circle',{cx:x,cy:y,r:isTransfer?6.5:4.5,fill:'#fff',stroke:isTransfer?'#253f39':network.lines.get(s.lines[0]).color,'stroke-width':isTransfer?2.5:2}));
  const [dx,dy]=offsets[s.id]||[0,-12];const text=svg('text',{x:x+dx,y:y+dy,'text-anchor':dx>0?'start':dx<0?'end':'middle','font-size':13,'font-weight':s.kind==='core'?700:500,fill:'#18443b','paint-order':'stroke',stroke:'#f5faf8','stroke-width':3,'stroke-linejoin':'round'});text.textContent=s.name;g.append(text);map.append(g);
 }
}
function resultCard(r){
 const root=$('routeResult');root.replaceChildren();
 if(!r){root.append(el('p','탐색 범위에서 연결된 경로가 없습니다.'));renderMap();return;}
 root.append(el('p',r.stops+'정거장 · 환승 '+r.transfers+'회','route-summary'),el('p','열차 소요시간·대기·실제 환승시간은 미제공','muted'));
 for(const leg of r.legs){
  const row=el('div',null,'route-step');
  if(leg.kind==='transfer'){
   row.append(el('strong',leg.station+' 환승'),el('p',network.lines.get(leg.fromLine).name+' → '+network.lines.get(leg.toLine).name));
  }else{
   row.append(badge(leg.line),el('strong',leg.stations[0]+' → '+leg.stations.at(-1)),el('p','다음 역: '+leg.stations[1]+' 방면 · 실제 열차 행선지는 현장 안내 확인'),el('p',leg.stations.join(' → ')+' ('+(leg.stations.length-1)+'정거장)','stops'));
  }root.append(row);
 }
 if(!r.legs.length)root.append(el('p','같은 역·노선입니다. 추가 이동이 없습니다.'));
 if(r.to==='충무로'){
  const info=el('div',null,'route-step');const approvedOnly=staticRelease&&staticRelease.sourceMode!=='OSM_ADVISORY';info.append(el('strong','캠퍼스 보행으로 전환'),el('p',approvedOnly?'8번 출구는 역사 내부 안내를 이용하세요. 이 승인 전용 정적본에는 OSM 예상 보행 경로가 포함되지 않을 수 있습니다.':'8번 출구는 역사 내부 안내를 이용하세요. 아래 링크로 실외 지도에 해당 출구를 출발지로 설정합니다.'));const a=el('a',approvedOnly?'승인된 실외 지도 ↗':'8번 출구 실외 길찾기 ↗','text-link');a.href=$('handoffLink').href;info.append(a);root.append(info);
 }else if(r.to==='동대입구'){
  const info=el('div',null,'route-step');info.append(el('strong','보행 연결 보류'),el('p','6번 출구 방향은 로터스관 공사 영향으로 연결하지 않습니다.'));root.append(info);
 }
 renderMap(r);
}
try{
 data=staticRelease?await releaseJson('map-data/transit-network.json'):await fetch(campusAsset('assets/reference/transit-network.json')).then(r=>{if(!r.ok)throw Error('지하철 데이터 조회 실패');return r.json();});
 network=validateTransitNetwork(data);fillStationOptions(from);fillStationOptions(to);from.value='혜화';to.value='충무로';lineOptions(from.value,fromLine);lineOptions(to.value,toLine);
 // Approved-only static exports must not promise source-advisory pedestrian paths.
 if(staticRelease&&staticRelease.sourceMode!=='OSM_ADVISORY'){
  for(const a of [$('campusLink'),$('handoffLink')]){a.href='map_outdoor.html';a.textContent='승인된 실외 지도 ↗';}
  $('handoffLink').previousElementSibling.textContent='역 내부 안내 표지에 따라 8번 출구로 이동하세요. 이 승인 전용 정적본에는 OSM 예상 보행 경로가 포함되지 않을 수 있습니다.';
 }
 from.addEventListener('change',()=>lineOptions(from.value,fromLine));to.addEventListener('change',()=>lineOptions(to.value,toLine));
 form.addEventListener('submit',event=>{event.preventDefault();try{resultCard(findTransitRoute(data,from.value,to.value,{priority:new FormData(form).get('priority'),fromLine:fromLine.value||null,toLine:toLine.value||null}));}catch{status.textContent='선택한 지하철 경로를 계산할 수 없습니다.';status.classList.add('error');}});
 for(const d of [from,to,fromLine,toLine,$('runTransit')])d.disabled=false;
 $('stationCount').textContent=data.scope.coreStationCount+'개 핵심역 · '+(data.stations.length-data.scope.coreStationCount)+'개 환승 연결역';$('dataAsOf').textContent='원천 대조 '+data.asOf;
 for(const l of data.lines)$('lineLegend').append(badge(l.id));stationRows();renderMap();
 status.textContent='노선 및 환승 정보 '+data.stations.length+'역 준비 완료';
}catch(error){status.classList.add('error');status.textContent='지하철 데이터 로드 실패: '+error.message;}
