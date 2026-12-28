// Reviewed outdoor polygon visibility graph; WGS84 source coordinates remain
// authoritative. Local affine metric projection is only for visibility tests.
// Construction zones are exclusion geometry: even touching their boundary
// is forbidden. No closure offset or inferred link is ever manufactured.
import {pointInWalkableArea,segmentInWalkableArea} from './walkable-areas.js';

const R=6371008.8,RAD=Math.PI/180,EPS=1e-7,PORTAL_EPS=0.001;
export const OUTDOOR_AREA_LIMITS=Object.freeze({areas:128,vertices:128,portals:32,temporary:2,zoneVertices:8192,zonePolygonVertices:512,zones:128,extentM:10000,derivedNodes:2048,derivedEdges:20000});
// Bounded local-geometry caches only. No graph, complete route, request
// location, cost, or portal authorization is cached. Geometry is copied and
// content-keyed each call so in-place mutation invalidates all old answers.
export const OUTDOOR_VISIBILITY_CACHE_LIMITS=Object.freeze({closureContexts:4,areaContexts:8,pairs:24000});
const closureCache=new Map(),areaCache=new Map(),segmentCache=new Map();
export function outdoorVisibilityCacheStats(){
 return {closureContexts:closureCache.size,areaContexts:areaCache.size,pairs:segmentCache.size};
}
const geometrySignature=value=>JSON.stringify(value,(_,v)=>Object.is(v,-0)?'__negative_zero__':v);
const copyRings=rings=>rings.map(r=>r.map(p=>p.slice()));
let geometrySerial=0;
function cachedGet(cache,key){
 if(!cache.has(key))return undefined;
 const value=cache.get(key);cache.delete(key);cache.set(key,value);return value;
}
function cachedPut(cache,key,value,limit){
 cache.set(key,value);if(cache.size>limit)cache.delete(cache.keys().next().value);
 return value;
}
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const point=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<=85;
const same=(a,b)=>a[0]===b[0]&&a[1]===b[1];
const validId=v=>typeof v==='string'&&/^[a-z0-9_-]{1,128}$/i.test(v);
const haversine=(a,b)=>{
 const dlat=(b[1]-a[1])*RAD,dlng=(b[0]-a[0])*RAD;
 const h=Math.sin(dlat/2)**2+Math.cos(a[1]*RAD)*Math.cos(b[1]*RAD)*Math.sin(dlng/2)**2;
 return 2*R*Math.asin(Math.sqrt(Math.max(0,Math.min(1,h))));
};
function projection(origin){
 const xScale=R*RAD*Math.cos(origin[1]*RAD),yScale=R*RAD;
 return p=>[(p[0]-origin[0])*xScale,(p[1]-origin[1])*yScale];
}
function bounds(rings){let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
 for(const r of rings)for(const p of r){minX=Math.min(minX,p[0]);minY=Math.min(minY,p[1]);maxX=Math.max(maxX,p[0]);maxY=Math.max(maxY,p[1]);}
 return [minX,minY,maxX,maxY];
}
const overlap=(a,b)=>a[0]<=b[2]+EPS&&b[0]<=a[2]+EPS&&a[1]<=b[3]+EPS&&b[1]<=a[3]+EPS;
function orient(a,b,c){const value=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);const tolerance=EPS*Math.max(1,dist(a,b));return Math.abs(value)<=tolerance?0:Math.sign(value);}
const bb=(a,b)=>[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])];
function touches(a,b,c,d){
 return overlap(bb(a,b),bb(c,d))&&orient(a,b,c)*orient(a,b,d)<=0&&orient(c,d,a)*orient(c,d,b)<=0;
}
function ringValid(r){
 if(r.length<4||dist(r[0],r.at(-1))>EPS)return false;
 let area=0;
 for(let i=0;i<r.length-1;i++){
  if(dist(r[i],r[i+1])<=EPS)return false;
  area+=r[i][0]*r[i+1][1]-r[i+1][0]*r[i][1];
  for(let j=i+2;j<r.length-1;j++){
   if(i===0&&j===r.length-2)continue;
   if(touches(r[i],r[i+1],r[j],r[j+1]))return false;
  }
 }
 return Math.abs(area)>EPS;
}
function convexRing(ring){let sign=0;for(let i=0;i<ring.length-1;i++){const a=ring[i],b=ring[(i+1)%(ring.length-1)],c=ring[(i+2)%(ring.length-1)],o=Math.sign((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]));if(!o)continue;if(sign&&o!==sign)return false;sign=o;}return sign!==0;}
function ringsValid(rings){
 if(!rings.length||!rings.every(ringValid))return false;
 for(let i=1;i<rings.length;i++){
  if(!pointInWalkableArea(rings[i][0],[rings[0]]))return false;
  for(let j=0;j<i;j++){
   for(let a=0;a<rings[i].length-1;a++)for(let b=0;b<rings[j].length-1;b++)if(touches(rings[i][a],rings[i][a+1],rings[j][b],rings[j][b+1]))return false;
   if(j>0&&(pointInWalkableArea(rings[i][0],[rings[j]])||pointInWalkableArea(rings[j][0],[rings[i]])))return false;
  }
 }
 return true;
}
function rawRingsValid(rings,max){
 return Array.isArray(rings)&&rings.length>0&&Array.from(rings).every(r=>Array.isArray(r)&&r.length>=4&&Array.from(r).every(point)&&same(r[0],r.at(-1)))&&rings.reduce((sum,r)=>sum+r.length,0)<=max&&bounds(rings)[2]-bounds(rings)[0]<180;
}
function closureData(zones){
 if(!Array.isArray(zones)||zones.length>OUTDOOR_AREA_LIMITS.zones)return null;
 const all=[];let count=0;
 for(const zone of zones){
  const geometry=zone?.geometry,polys=geometry?.type==='Polygon'?[geometry.coordinates]:geometry?.type==='MultiPolygon'?geometry.coordinates:null;
  if(!Array.isArray(polys)||!polys.length)return null;
  for(const rings of polys){
   if(!rawRingsValid(rings,OUTDOOR_AREA_LIMITS.zonePolygonVertices))return null;
   count+=rings.reduce((sum,r)=>sum+r.length,0);
   if(count>OUTDOOR_AREA_LIMITS.zoneVertices)return null;
   all.push(rings);
  }
 }
 const signature=geometrySignature(all),cached=cachedGet(closureCache,signature);
 if(cached!==undefined)return cached;
 const result=[];
 // Own coordinates independently of mutable snapshot inputs.
 for(const rings of all.map(copyRings)){
  // Validate before regional bounding-box exclusion so malformed review
  // geometry never silently becomes an ignored closure.
  if(!ringsValid(rings.map(r=>r.map(projection(rings[0][0])))))return null;
  result.push({rings,bbox:bounds(rings)});
 }
 return cachedPut(closureCache,signature,{token:++geometrySerial,result},OUTDOOR_VISIBILITY_CACHE_LIMITS.closureContexts);
}
function blockedPoint(p,zones){return zones.some(z=>overlap(bb(p,p),z.bbox)&&pointInWalkableArea(p,z.rings));}
function blockedSegment(a,b,zones){
 const box=bb(a,b);
 for(const {rings,bbox} of zones){
  if(!overlap(box,bbox))continue;
  if(pointInWalkableArea(a,rings)||pointInWalkableArea(b,rings))return true;
  for(const r of rings)for(let i=1;i<r.length;i++)if(touches(a,b,r[i-1],r[i]))return true;
 }
 return false;
}
function immutableAreaGeometry(area,zones){
 const input=area?.polygon?.coordinates;
 if(!validId(area?.id)||(area.state!=null&&area.state!=='OPEN')||area.polygon?.type!=='Polygon'||!rawRingsValid(input,OUTDOOR_AREA_LIMITS.vertices))return null;
 const signature=geometrySignature(input),key=zones.token+'|'+signature;
 const cached=cachedGet(areaCache,key);if(cached!==undefined)return cached;
 const source=copyRings(input),project=projection(source[0][0]),rings=source.map(r=>r.map(project)),bbox=bounds(rings);
 if(Math.hypot(bbox[2]-bbox[0],bbox[3]-bbox[1])>OUTDOOR_AREA_LIMITS.extentM||!ringsValid(rings))return null;
 const region=bounds(source);
 const relevant=zones.result.filter(z=>overlap(region,z.bbox)).map(z=>{const r=z.rings.map(r=>r.map(project));return {rings:r,bbox:bounds(r)};});
 const data={source,project,rings,relevant,convex:rings.length===1&&convexRing(rings[0]),token:++geometrySerial};
 return cachedPut(areaCache,key,data,OUTDOOR_VISIBILITY_CACHE_LIMITS.areaContexts);
}
function areaData(area,nodes,zones){
 const geometry=immutableAreaGeometry(area,zones);if(!geometry)return null;
 const {source,project,rings,relevant}=geometry;
 const congestion=area.congestion??0;
 if(!Number.isFinite(congestion)||congestion<0||congestion>1||!Array.isArray(area.portals))return null;
 const fixed=area.portals.filter(p=>p?.temporary!==true),temp=area.portals.filter(p=>p?.temporary===true);
 if(fixed.length<2||fixed.length>OUTDOOR_AREA_LIMITS.portals||temp.length>OUTDOOR_AREA_LIMITS.temporary)return null;
 const vertices=[],ids=new Set();
 function addPortal(p,temporary){
  const id=String(p?.id??''),n=nodes.get(id),ll=n?[n.lng,n.lat]:null;
  if(!validId(id)||ids.has(id)||!point(p.point)||!point(ll)||(n.virtual===true)!==temporary||haversine(ll,p.point)>PORTAL_EPS)return false;
  ids.add(id);const xy=project(ll);
  if(!pointInWalkableArea(xy,rings))return false;
  // A valid fixed portal intersecting a closure is omitted, not relocated.
  if(!blockedPoint(xy,relevant))vertices.push({id,ll,xy,temporary});
  return true;
 }
 for(const p of [...fixed].sort((a,b)=>String(a.id).localeCompare(String(b.id))))if(!addPortal(p,false))return null;
 const fixedCount=vertices.length; // closed portals do not count as usable exits
 if(fixedCount<1)return null;
 const usableFixedVertices=[...vertices];
 for(let r=0;r<source.length;r++)for(let i=0;i<source[r].length-1;i++){
  const ll=source[r][i],xy=rings[r][i];
  if(blockedPoint(xy,relevant)||vertices.some(v=>dist(v.xy,xy)<=EPS))continue;
  const id='outarea-'+area.id+'-v'+r+'-'+i;
  if(nodes.has(id))return null;
  vertices.push({id,ll,xy,derived:true});
 }
 for(const p of [...temp].sort((a,b)=>String(a.id).localeCompare(String(b.id))))if(!addPortal(p,true))return null;
 return {...geometry,area,vertices,usableFixedVertices,congestion};
}
function inputs(tables){
 const areas=tables?.outdoor_walkable_areas??[],nodes=tables?.outdoor_nodes??[],edges=tables?.outdoor_edges??[];
 if(!Array.isArray(areas)||areas.length>OUTDOOR_AREA_LIMITS.areas||!Array.isArray(nodes)||!Array.isArray(edges))return null;
 const zones=closureData(tables.construction_zones??[]);if(!zones)return null;
 const byId=new Map(nodes.map(n=>[String(n.id),n]));
 if(byId.size!==nodes.length||new Set(areas.map(a=>a?.id)).size!==areas.length)return null;
 return {areas,nodes,edges,zones,byId};
}
function makeVirtual(id,ll,name=''){return {id,name,type:'waypoint',lng:ll[0],lat:ll[1],virtual:true};}
const segmentKey=(a,b)=>a.id<b.id?[a.id,b.id]:[b.id,a.id];
function visibleSegment(data,a,b){
 if(dist(a.xy,b.xy)<=EPS)return false;
 if(data.convex&&!data.relevant.length)return true;
 const evaluate=()=> (data.convex||segmentInWalkableArea(a.xy,b.xy,data.rings))&&!blockedSegment(a.xy,b.xy,data.relevant);
 // Temporary clicks remain request-local: never store their coordinates
 // in a retained cache, even for visibility booleans.
 if(a.temporary||b.temporary)return evaluate();
 const first=a.ll.join(','),second=b.ll.join(',');
 // Preserve original directional floating-point evaluation order.
 const key=data.token+'|'+first+'|'+second;
 const cached=cachedGet(segmentCache,key);
 if(cached!==undefined)return cached;
 return cachedPut(segmentCache,key,evaluate(),OUTDOOR_VISIBILITY_CACHE_LIMITS.pairs);
}
export function expandOutdoorWalkableAreas(tables){
 const input=inputs(tables);if(!input||!input.areas.length)return tables;
 const outdoor_nodes=[...input.nodes],outdoor_edges=[...input.edges],nodeIds=new Set(input.byId.keys()),edgeIds=new Set(input.edges.map(e=>String(e.id)));
 let generatedNodes=0,generatedEdges=0;
 for(const area of [...input.areas].sort((a,b)=>String(a?.id).localeCompare(String(b?.id)))){
  const data=areaData(area,input.byId,input.zones);if(!data)continue;
  const {vertices,rings,relevant,congestion}=data,derived=vertices.filter(v=>v.derived),newEdges=[];
  if(generatedNodes+derived.length>OUTDOOR_AREA_LIMITS.derivedNodes||derived.some(v=>nodeIds.has(v.id)))continue;
  let overflow=false;
  for(let i=0;i<vertices.length&&!overflow;i++)for(let j=i+1;j<vertices.length;j++){
   let a=vertices[i],b=vertices[j];
   if(!visibleSegment(data,a,b))continue;
   const [first,second]=segmentKey(a,b);if(a.id!==first)[a,b]=[b,a];
   const id='outarea-'+area.id+'-edge-'+first.length+'-'+first+'-'+second;
   if(edgeIds.has(id)||generatedEdges+newEdges.length>=OUTDOOR_AREA_LIMITS.derivedEdges){overflow=true;break;}
   newEdges.push({id,from_node:a.id,to_node:b.id,distance:haversine(a.ll,b.ll),type:'walk',direction:'bidirectional',congestion,restriction_penalty:0,elevation_diff:null,grade_quality:'UNKNOWN',accessibility_status:'UNKNOWN',path_points:[a.ll,b.ll].map(p=>[p[1],p[0]]),virtual:true,area_id:area.id});
  }
  if(overflow)continue; // all-or-nothing area under global bounds
  for(const v of derived){outdoor_nodes.push(makeVirtual(v.id,v.ll));nodeIds.add(v.id);}
  for(const e of newEdges){outdoor_edges.push(e);edgeIds.add(e.id);}
  generatedNodes+=derived.length;generatedEdges+=newEdges.length;
 }
 return {...tables,outdoor_nodes,outdoor_edges};
}

// Request-local attachment only. The immutable snapshot remains untouched.
// Existing persisted edge filtering remains the server's responsibility.
export function attachTemporaryOutdoorAreaPoint(tables,{lng,lat,key='point'}={}){
 const ll=[lng,lat];if(!point(ll)||!validId(key)||key.length>32)return null;
 const input=inputs(tables);if(!input)return null;
 const hits=[];
 for(const area of input.areas){
  const data=areaData(area,input.byId,input.zones);if(!data)continue;
  const xy=data.project(ll);
  if(pointInWalkableArea(xy,data.rings)&&!blockedPoint(xy,data.relevant))hits.push(data);
 }
 if(hits.length!==1)return null;
 const data=hits[0],{area}=data,existing=area.portals.find(p=>haversine(p.point,ll)<=EPS);
 if(existing)return {tables,nodeId:existing.id,areaId:area.id};
 if(area.portals.filter(p=>p.temporary===true).length>=OUTDOOR_AREA_LIMITS.temporary)return null;
 const id='temporary-outarea-'+area.id+'-'+key;
 if(input.byId.has(id))return null;
 const next={...tables,outdoor_nodes:[...input.nodes,makeVirtual(id,ll,'지도 선택 위치')],outdoor_walkable_areas:input.areas.map(a=>a.id===area.id?{...a,portals:[...a.portals,{id,point:ll,temporary:true}]}:a)};
 // Require an actual derived connection; a closure-isolated selection must
 // not become an apparently routable endpoint. Also detects exceeded bounds.
 const expanded=expandOutdoorWalkableAreas(next),adj=new Map();
 for(const e of expanded.outdoor_edges||[]){
  if(!e.virtual||e.area_id!==area.id)continue;
  if(!adj.has(e.from_node))adj.set(e.from_node,[]);
  if(!adj.has(e.to_node))adj.set(e.to_node,[]);
  adj.get(e.from_node).push(e.to_node);adj.get(e.to_node).push(e.from_node);
 }
 const target=new Set(data.usableFixedVertices.map(v=>v.id)),visited=new Set([id]),queue=[id];
 let reachable=false;
 for(let i=0;i<queue.length&&!reachable;i++){
  const v=queue[i];if(target.has(v)){reachable=true;break;}
  for(const n of adj.get(v)||[])if(!visited.has(n)){visited.add(n);queue.push(n);}
 }
 if(!reachable)return null;
 return {tables:next,nodeId:id,areaId:area.id};
}
