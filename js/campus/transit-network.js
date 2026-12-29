// Bounded public transit topology, deliberately independent of the pedestrian graph.
// Stops and transfers are exact counts; no unsupported timetable, time or geometry.
const nameOf=x=>String(x).split(/[（(]/u)[0].trim();
const key=(s,l)=>JSON.stringify([s,l]);
const isId=x=>typeof x==='string'&&/^\d+$/.test(x);
const point=x=>Array.isArray(x)&&x.length===2&&x.every(Number.isFinite)&&x[0]>=126&&x[0]<=128&&x[1]>=36&&x[1]<=38;
const coreOrders={'3':['안국','종로3가','을지로3가','충무로','동대입구','약수','금호','옥수'],'4':['혜화','동대문','동대문역사문화공원','충무로','명동','회현','서울역']};
const same=(a,b)=>Array.isArray(a)&&a.length===b.length&&a.every((v,i)=>v===b[i]);
function require(condition,message){if(!condition)throw Error('지하철 데이터 검증 실패: '+message);}

export function validateTransitNetwork(network){
 require(network?.schema==='DGU_TRANSIT_NETWORK_V1'&&Array.isArray(network.stations)&&Array.isArray(network.lines),'형식');
 const stations=new Map(),lines=new Map(),membership=new Map(),evidence=new Map();
 for(const s of network.stations){
  require(s&&typeof s.id==='string'&&s.id===s.name&&!stations.has(s.id)&&point(s.coordinate)&&isId(s.representativeOsmNodeId)&&Array.isArray(s.lines)&&Array.isArray(s.externalTransfers),'역 정보');
  stations.set(s.id,s);membership.set(s.id,[]);evidence.set(s.id,[]);
 }
 for(const l of network.lines){
  require(l&&typeof l.id==='string'&&/^[1-6]$/.test(l.id)&&!lines.has(l.id)&&isId(l.routeMasterId)&&/^#[0-9a-f]{6}$/i.test(l.color)&&typeof l.name==='string'&&['core','transfer-connector'].includes(l.kind)&&Array.isArray(l.stationIds)&&l.stationIds.length>=2&&new Set(l.stationIds).size===l.stationIds.length&&l.stationIds.every(id=>stations.has(id)),'노선 정보');
  require((l.kind==='core')===Object.hasOwn(coreOrders,l.id),'핵심 노선 구분');
  if(l.kind==='core')require(same(l.stationIds,coreOrders[l.id]),'앞뒤 3역 합집합');
  require(Array.isArray(l.directions)&&l.directions.length===2,'양방향 운행 근거');
  for(let i=0;i<2;i++){
   const d=l.directions[i],order=i?l.stationIds.slice().reverse():l.stationIds;
   require(d&&isId(d.osmRelationId)&&Number.isInteger(d.version)&&d.version>0&&same(d.directionStationIds,order)&&Array.isArray(d.orderedStops)&&d.orderedStops.length===order.length,'운행 근거 순서');
   for(let j=0;j<order.length;j++){
    const stop=d.orderedStops[j];
    require(stop&&nameOf(stop.name)===order[j]&&isId(stop.osmNodeId)&&Number.isInteger(stop.version)&&stop.version>0&&point(stop.coordinate)&&Number.isInteger(stop.stopIndex)&&(!j||stop.stopIndex===d.orderedStops[j-1].stopIndex+1),'연속 정차 근거');
    evidence.get(order[j]).push(stop);
   }
  }
  lines.set(l.id,l);for(const id of l.stationIds)membership.get(id).push(l.id);
 }
 require(same([...lines.keys()].sort(),['1','2','3','4','5','6']),'지원 노선');
 const coreSet=new Set(Object.values(coreOrders).flat());
 require(network.scope?.radiusStations===3&&network.scope?.coreStationCount===coreSet.size&&Object.entries(coreOrders).every(([l,order])=>same(network.scope?.coreLineStationIds?.[l],order)),'요청 범위');
 for(const [id,s] of stations){
  require(same(s.lines.slice().sort(),membership.get(id).sort())&&s.lines.length>0&&s.kind===(coreSet.has(id)?'core':'transfer-connector'),'역·노선 일치');
  require(evidence.get(id).some(e=>e.osmNodeId===s.representativeOsmNodeId&&same(e.coordinate,s.coordinate)),'대표 좌표 근거');
  const names=new Set(s.lines);
  for(const ext of s.externalTransfers){
   require(ext&&typeof ext.line==='string'&&!names.has(ext.line)&&ext.routingEligible===false&&isId(ext.routeMasterId)&&Array.isArray(ext.evidence)&&ext.evidence.length>=1,'범위 밖 환승');
   names.add(ext.line);
   for(const e of ext.evidence)require(e&&isId(e.osmRelationId)&&Number.isInteger(e.version)&&e.version>0&&nameOf(e.stop?.name)===id&&isId(e.stop?.osmNodeId)&&point(e.stop?.coordinate),'외부 환승 근거');
  }
 }
 return {stations,lines};
}

export function findTransitRoute(network,from,to,{priority='transfers',fromLine=null,toLine=null}={}){
 const {stations,lines}=validateTransitNetwork(network);
 if(!['transfers','stops'].includes(priority))throw Error('지원하지 않는 탐색 방식');
 if(!stations.has(from)||!stations.has(to))throw Error('지원 범위에 없는 역');
 if(fromLine!=null&&!stations.get(from).lines.includes(fromLine)||toLine!=null&&!stations.get(to).lines.includes(toLine))throw Error('해당 역에서 탐색할 수 없는 노선');
 const starts=(fromLine?[fromLine]:stations.get(from).lines).map(l=>key(from,l));
 const ends=new Set((toLine?[toLine]:stations.get(to).lines).map(l=>key(to,l)));
 const states=new Map(),edges=new Map();
 for(const l of lines.values())for(const station of l.stationIds){const k=key(station,l.id);states.set(k,{station,line:l.id});edges.set(k,[]);}
 const add=(a,b,leg)=>edges.get(a).push({to:b,leg});
 for(const l of lines.values())for(let i=1;i<l.stationIds.length;i++){
  const a=l.stationIds[i-1],b=l.stationIds[i],ka=key(a,l.id),kb=key(b,l.id);
  add(ka,kb,{kind:'ride',line:l.id,from:a,to:b,direction:l.directions[0].name});
  add(kb,ka,{kind:'ride',line:l.id,from:b,to:a,direction:l.directions[1].name});
 }
 for(const s of stations.values())for(const l of s.lines)for(const next of s.lines)if(l!==next)add(key(s.id,l),key(s.id,next),{kind:'transfer',station:s.id,fromLine:l,toLine:next});
 const compare=(a,b)=>priority==='transfers'?a.transfers-b.transfers||a.stops-b.stops:a.stops-b.stops||a.transfers-b.transfers;
 const score=new Map(),previous=new Map(),frontier=new Set();
 for(const s of starts){score.set(s,{transfers:0,stops:0});frontier.add(s);}
 let best=null;
 while(frontier.size){
  let u=null;for(const k of frontier)if(u===null||compare(score.get(k),score.get(u))<0)u=k;
  frontier.delete(u);
  if(ends.has(u)){best=u;break;}
  for(const edge of edges.get(u)){
   const c=score.get(u),next={transfers:c.transfers+Number(edge.leg.kind==='transfer'),stops:c.stops+Number(edge.leg.kind==='ride')};
   if(!score.has(edge.to)||compare(next,score.get(edge.to))<0){score.set(edge.to,next);previous.set(edge.to,{from:u,leg:edge.leg});frontier.add(edge.to);}
  }
 }
 if(best===null)return null;
 const steps=[];let u=best;while(previous.has(u)){const p=previous.get(u);steps.unshift(p.leg);u=p.from;}
 const legs=[];for(const s of steps){
  if(s.kind==='transfer'){legs.push(s);continue;}
  const last=legs.at(-1);
  if(last?.kind==='ride'&&last.line===s.line&&last.direction===s.direction)last.stations.push(s.to);
  else legs.push({kind:'ride',line:s.line,direction:s.direction,stations:[s.from,s.to]});
 }
 return {from,to,fromLine:states.get(u).line,toLine:states.get(best).line,priority,...score.get(best),steps,legs,estimatedSeconds:null,geometry:null};
}
