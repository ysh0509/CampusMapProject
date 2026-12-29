import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {readTransitData} from './transit-public-data.mjs';
import {readExpandedOsmAdvisory} from './osm-radius-extension.mjs';
import {loadCampusMapContext} from './campus-outdoor-survey.mjs';
const seed=name=>readFile(new URL('../database/seed/'+name+'.json',import.meta.url),'utf8').then(JSON.parse);
const coord=n=>[n.lon,n.lat];
const allowed=new Set(['footway','pedestrian','path','steps','service','residential','living_street']);
// These mapped ways approach the eastern construction area reported by the user.
// This is a conservative advisory exclusion, not a surveyed closure polygon.
// In particular the Dongdae 6 approach, middle gate and ambiguous new connector
// stay out until a current field survey establishes a safe connection.
export const heldWayIds=new Set(['244214869','244214867','566334259','566334263','1486829944']);
const deny=new Set(['no','private','customers','permit','destination','delivery','agricultural','forestry','restricted']);
const acceptable=tags=>allowed.has(tags.highway)&&!deny.has(tags.access)&&!deny.has(tags.foot)&&!tags.construction&&!tags.proposed&&!tags.indoor&&!['yes','-1'].includes(tags['oneway:foot']);
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const eq=(a,b)=>a?.length===2&&b?.length===2&&a[0]===b[0]&&a[1]===b[1];
const distance=(a,b)=>{const rad=Math.PI/180,dp=(b[1]-a[1])*rad,dl=(b[0]-a[0])*rad,h=Math.sin(dp/2)**2+Math.cos(a[1]*rad)*Math.cos(b[1]*rad)*Math.sin(dl/2)**2;return 6371000*2*Math.asin(Math.min(1,Math.sqrt(h)));};
export function buildOsmAdvisorySnapshot(survey,approaches,topography,verification,footprints,spaces){
 const tables=Object.fromEntries(['buildings','floors','indoor_nodes','outdoor_nodes','indoor_edges','outdoor_edges','transfer_edges','node_status','walkable_areas','outdoor_walkable_areas','outdoor_pois','construction_zones'].map(k=>[k,[]]));
 if(verification.schemaVersion!=='DGU-OSM-ROUTING-SOURCE-VERIFICATION-v1')throw Error('Missing independent raw OSM evidence');
 const nodes=new Map(),edges=new Map(),topo=new Map(topography.nodes.map(n=>[n.osmNodeId,n]));
 const addNode=(id,c,tags={})=>{if(!/^\d+$/.test(id)||!Array.isArray(c)||c.length!==2||!c.every(Number.isFinite)||c[0]<126.99||c[0]>127.01||c[1]<37.55||c[1]>37.57)throw Error('Invalid source coordinate');const existing=nodes.get(id);if(existing&&!eq(c,[existing.lng,existing.lat]))throw Error('Conflicting OSM node '+id);if(existing)return;
  const t=topo.get(id),e=t&&eq(c,[t.lon,t.lat])&&Number.isFinite(t.estimatedTopoTinElevationM)?t.estimatedTopoTinElevationM:null;
  nodes.set(id,{id:'osm-'+id,name:tags.name||'보행 지점 '+id,lat:c[1],lng:c[0],type:'walk',estimated_elevation:e,elevation:null,elevation_quality:e==null?'UNKNOWN':'TOPOGRAPHIC_TIN_ESTIMATE',accessibility_status:'UNKNOWN',sourceNodeId:id});
 };
 for(const n of survey.nodes)addNode(n.id,coord(n),n.tags);
 const addEdge=(way,version,a,b,coords,tags,sourceType)=>{
  if(heldWayIds.has(way)||!acceptable(tags))return;
  const raw=verification.ways[way];
  if(!raw||String(raw.version)!==String(version)||!raw.nodeIds.some((id,i)=>id===a&&raw.nodeIds[i+1]===b||id===b&&raw.nodeIds[i+1]===a)||!eq(coords[0],verification.nodes[a]?.coordinate)||!eq(coords[1],verification.nodes[b]?.coordinate))throw Error('Fresh OSM source does not bind segment '+way+':'+a+':'+b);
  if(!acceptable(raw.tags)||['access','foot','highway','oneway:foot'].some(k=>(raw.tags[k]??null)!==(tags[k]??null)))throw Error('OSM access policy mismatch');
  if([a,b].some(id=>{const t=verification.nodes[id]?.tags||{};return deny.has(t.access)||deny.has(t.foot)||t.barrier&&t.barrier!=='gate'&&t.barrier!=='bollard';}))return;
  const n=nodes.get(a),m=nodes.get(b);if(!n||!m||a===b||!eq(coords[0],[n.lng,n.lat])||!eq(coords[1],[m.lng,m.lat]))throw Error('Unbound OSM segment');
  const d=distance(coords[0],coords[1]);if(d<.05||d>500)throw Error('Invalid source segment distance');
  const id='osm-'+way+'-'+[a,b].sort().join('-');
  if(edges.has(id))return; // exact shared segment only, never geometric intersection
  const mixed=['service','residential','living_street'].includes(tags.highway);
  const type=tags.highway==='steps'?'stairs':tags.footway==='crossing'?'crosswalk':'walk';
  const rise=d>=30&&n.estimated_elevation!=null&&m.estimated_elevation!=null?m.estimated_elevation-n.estimated_elevation:null;
  edges.set(id,{id,from_node:n.id,to_node:m.id,distance:Math.round(d*1000)/1000,type,direction:'bidirectional',path_points:coords.map(([x,y])=>[y,x]),grade_quality:rise==null?'UNKNOWN':'TOPOGRAPHIC_TIN_ESTIMATE',elevation_diff:rise,slope_ratio:rise==null?null:rise/d,accessibility_status:'UNKNOWN',accessible:false,congestion:0,restriction_penalty:mixed ? .35 : 0,source:{type:sourceType,wayId:way,version:String(version),url:'https://www.openstreetmap.org/way/'+way,mixedTraffic:mixed}});
 };
 for(const w of survey.ways){
  if(!acceptable(w.tags)||heldWayIds.has(w.sourceId))continue;
  for(const s of w.segments){
   if(s.scope!=='INSIDE')continue;
   // Full source verification below includes repeated closing nodes omitted by the older display-oriented evidence list.
   const a=nodes.get(s.fromNode),b=nodes.get(s.toNode);addEdge(w.sourceId,w.sourceVersion,s.fromNode,s.toNode,[[a.lng,a.lat],[b.lng,b.lat]],w.tags,'CAMPUS_OSM');
  }
 }
 for(const r of approaches){
  if(r.fieldClosureHold!==false||r.noInventedStationConnector!==true)continue;
  for(const n of r.nodes)addNode(n.id,n.coordinate,n.id===r.stationExit?.sourceNodeId&&r.unconnectedExitGapM===0?{name:'충무로역 8번 출구'}:{});
  for(const e of r.edges)addEdge(e.sourceWayId,e.sourceWayVersion,e.from,e.to,e.coordinates,e.tags,'STATION_APPROACH_OSM');
 }
 const used=new Set([...edges.values()].flatMap(e=>[e.from_node,e.to_node]));
 tables.outdoor_nodes=[...nodes.values()].filter(n=>used.has(n.id));
 tables.outdoor_edges=[...edges.values()];
 for(const p of survey.pois.filter(p=>p.name)){
  const n=nodes.get(p.attachedNetworkNodeId),linked=p.type==='CAMPUS_GATE'&&n&&used.has(n.id)&&eq([p.lon,p.lat],[n.lng,n.lat]);
  tables.outdoor_pois.push({source_id:p.sourceId,label:p.name,lat:p.lat,lng:p.lon,poi_kind:p.type==='CAFE_CANDIDATE'?'CAFE':'CAMPUS_GATE',routing_node_id:linked?n.id:null});
 }
 for(const r of approaches.filter(r=>!r.fieldClosureHold&&r.unconnectedExitGapM===0)){const n=nodes.get(r.stationExit.sourceNodeId);if(n&&used.has(n.id))tables.outdoor_pois.push({source_id:r.stationExit.sourceNodeId,label:n.name,lat:n.lat,lng:n.lng,poi_kind:'STATION',routing_node_id:n.id});}
 const connected=new Map();for(const e of tables.outdoor_edges){for(const [a,b] of [[e.from_node,e.to_node],[e.to_node,e.from_node]]){if(!connected.has(a))connected.set(a,new Set());connected.get(a).add(b);}}
 const seen=new Set(),componentSizes=[],components=[];for(const a of connected.keys()){if(seen.has(a))continue;const q=[a];seen.add(a);for(const b of q)for(const c of connected.get(b)||[])if(!seen.has(c)){seen.add(c);q.push(c);}componentSizes.push(q.length);components.push(q);}
 // Name a public graph waypoint near an existing building/space polygon.
 // This is a search aid only: no artificial edge, doorway or indoor access.
 const main=new Set(components.sort((a,b)=>b.length-a.length)[0]||[]);
 const byId=new Map(tables.outdoor_nodes.map(n=>[n.id,n]));
 const polygonDistance=(point,ring)=>{
  let inside=false,min=Infinity;const scaleX=111195*Math.cos(point[1]*Math.PI/180),scaleY=111195;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
   const a=ring[j],b=ring[i];if((a[1]>point[1])!==(b[1]>point[1])&&point[0]<(b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])+a[0])inside=!inside;
   const ax=(a[0]-point[0])*scaleX,ay=(a[1]-point[1])*scaleY,bx=(b[0]-point[0])*scaleX,by=(b[1]-point[1])*scaleY,vx=bx-ax,vy=by-ay,len=vx*vx+vy*vy,t=len?Math.max(0,Math.min(1,-(ax*vx+ay*vy)/len)):0;min=Math.min(min,Math.hypot(ax+t*vx,ay+t*vy));
  }
  return inside?null:min;
 };
 const landmarks=[...footprints.footprints,...spaces.areas].filter(p=>p.name&&p.geometry?.type==='Polygon'&&!/혜화관|학술관|문화관$|로터스|남산학사|신공학관/.test(p.name));
 for(const f of landmarks){
  const ring=f.geometry.coordinates[0];let best=null;
  for(const id of main){const n=byId.get(id),d=polygonDistance([n.lng,n.lat],ring);if(d!==null&&d<=25&&(!best||d<best.d))best={n,d};}
  if(!best)continue;
  const {n,d}=best,label=f.name+' 인근 보행 지점';
  (n.searchAliases??=[]).push(label);
  // Marker is located exactly at the existing graph node, not a building center.
  tables.outdoor_pois.push({source_id:'near-'+(f.id||f.source?.id),label,lat:n.lat,lng:n.lng,poi_kind:'NEARBY_WAYPOINT',routing_node_id:n.id,nearbyDistanceM:Math.round(d),notEntrance:true});
 }
 for(const n of tables.outdoor_nodes)if(n.searchAliases&&n.name.startsWith('보행 지점 '))n.name=n.searchAliases.join(' / ');
 return {source:'OSM_ADVISORY',dynamicState:'NOT_CONNECTED',advisory:true,asOf:survey.asOf,license:survey.license,limitations:['현장 미검증 OSM 기반 예상 경로','혼용도로는 차량 주의','로터스관 영향 구간 및 연결 미확인 출입구 제외','계단 회피는 무장애 인증이 아님','실시간 통제 미연동'],sourceEvidence:{campus:survey.osmQuery,rawVerifiedAt:verification.retrievedAtKST,heldWayIds:[...heldWayIds],componentSizes:componentSizes.sort((a,b)=>b-a),mixedTrafficEdges:tables.outdoor_edges.filter(e=>e.source.mixedTraffic).length},tables};
}
export async function readBaseOsmAdvisory(){
 const [survey,station,extension,topo,raw,footprints,spaces]=await Promise.all(['dgu-seoul-campus-outdoor-osm-evidence','dgu-seoul-station-approach-evidence','dgu-seoul-station-approach-extension-evidence','dgu-seoul-topographic-elevation-evidence','dgu-osm-routing-source-verification','dgu-seoul-campus-building-footprints-osm-evidence','dgu-seoul-campus-public-space-evidence'].map(seed));
 return buildOsmAdvisorySnapshot(survey,[...station.routes,...extension.routes],topo,raw,footprints,spaces);
}
export async function readOsmAdvisory(){return readExpandedOsmAdvisory(await readBaseOsmAdvisory());}
export async function readOsmStaticRelease(){
 const snapshot=await readOsmAdvisory(),context=await loadCampusMapContext(),transit=await readTransitData(),svgs={};
 const files={'map-data/snapshot.json':digest(snapshot),'map-data/context.json':digest(context),'map-data/transit-network.json':digest(transit)};
 return {snapshot,context,svgs,transit,release:{revision:digest(files),sourceRevision:snapshot.asOf,generatedAt:new Date().toISOString(),dynamicState:'NOT_CONNECTED',sourceMode:'OSM_ADVISORY',files}};
}
