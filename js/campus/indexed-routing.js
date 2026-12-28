// Compact CSR representation for worker transfer. Node/arc identities stay
// exact; no change to the common pathfinding cost or tie-breaking contract.
import {routingEdgeCost,routingDistance,ROUTING_PROFILES,ROUTING_ENGINE_VERSION} from './pathfinder.js';
const VERSION='CSR_ROUTING_V1';
function cleanGrade(edge,distance){return edge.slope_ratio!=null?Number(edge.slope_ratio):edge.elevation_diff!=null&&distance>0?Number(edge.elevation_diff)/distance:NaN;}
function gradeCode(e){if(e.type!=='outdoor'||e.grade_quality==null)return 0;if(['UNKNOWN','LEGACY_UNVERIFIED'].includes(e.grade_quality))return 1;if(['COARSE_ESTIMATE','TOPOGRAPHIC_TIN_ESTIMATE','NATIVE_DEM_ESTIMATE'].includes(e.grade_quality))return 2;return 3;}
export function buildIndexedRoutingWorkerGraph(graphObj){
 const ids=[...graphObj.nodeMap.keys()],n=ids.length,lookup=new Map(ids.map((id,i)=>[id,i]));if(n>=0xffffffff)throw Error('Indexed graph node capacity exceeded');
 const rank=new Uint32Array(n),order=ids.map((_,i)=>i).sort((a,b)=>String(ids[a]).localeCompare(String(ids[b])));for(let i=0;i<n;i++)rank[order[i]]=i;
 const coordinates=new Float64Array(n*2),flags=new Uint8Array(n),planes=new Uint32Array(n),planeIds=new Map();
 for(let i=0;i<n;i++){const v=graphObj.nodeMap.get(ids[i]);if(v.type==='outdoor'){flags[i]=1;coordinates[i*2]=Number(v.lat);coordinates[i*2+1]=Number(v.lng);}else if(v.type==='indoor'){flags[i]=(v.coordinate_unit==='metre'?2:0)|(v.coordinate_space==='BUILDING_LOCAL'?4:0);coordinates[i*2]=Number(v.x);coordinates[i*2+1]=Number(v.y);const key=JSON.stringify([v.building_id,v.floor_id]);if(!planeIds.has(key))planeIds.set(key,planeIds.size+1);planes[i]=planeIds.get(key);}}
 let max=0;for(const neighbors of graphObj.graph.values())max+=neighbors.length;if(max>=0xffffffff)throw Error('Indexed graph arc capacity exceeded');
 const offsets=new Uint32Array(n+1),destination=new Uint32Array(max),source=new Uint32Array(max),distance=new Float64Array(max),optimal=new Float64Array(max),fastest=new Float64Array(max),blocked=new Uint8Array(max),gradeType=new Uint8Array(max),grade=new Float64Array(max),arcIds=[];let hasTransit=false,m=0;
 for(let i=0;i<n;i++){offsets[i]=m;for(const neighbor of graphObj.graph.get(ids[i])||[]){
  const e=neighbor?.edge,to=lookup.get(neighbor?.to);if(String(e?.edgeType||'').toLowerCase()==='subway')hasTransit=true;
  if(to==null||!e?.arcId||e.from!==ids[i]||e.to!==neighbor.to||(graphObj.arcMap&&graphObj.arcMap.get(e.arcId)!==e))continue;
  arcIds.push(e.arcId);destination[m]=to;source[m]=i;distance[m]=routingDistance(e);optimal[m]=routingEdgeCost(e,'optimal');fastest[m]=routingEdgeCost(e,'fastest');blocked[m]=Number(!Number.isFinite(routingEdgeCost(e,'stairs_avoid')));gradeType[m]=gradeCode(e);grade[m]=cleanGrade(e,distance[m]);if(String(e.edgeType||'').toLowerCase()==='subway')hasTransit=true;m++;
 }}offsets[n]=m;
 return {indexedVersion:VERSION,snapshotRevision:graphObj.snapshotRevision??null,ids,arcIds,rank,coordinates,flags,planes,offsets,destination:destination.subarray(0,m),source:source.subarray(0,m),distance:distance.subarray(0,m),optimal:optimal.subarray(0,m),fastest:fastest.subarray(0,m),blocked:blocked.subarray(0,m),gradeType:gradeType.subarray(0,m),grade:grade.subarray(0,m),hasTransit};
}
export function indexedTransferList(g){return [g.rank,g.coordinates,g.flags,g.planes,g.offsets,g.destination,g.source,g.distance,g.optimal,g.fastest,g.blocked,g.gradeType,g.grade].map(a=>a.buffer);}
export function isIndexedRoutingGraph(v){return v?.indexedVersion===VERSION;}
class NumericHeap {
 constructor(rank){this.rank=rank;this.ids=[];this.cost=[];this.priority=[];}
 get size(){return this.ids.length;}
 less(aId,aCost,aPriority,bId,bCost,bPriority){return aPriority!==bPriority?aPriority<bPriority:aCost!==bCost?aCost<bCost:this.rank[aId]<this.rank[bId];}
 push(id,c,p){const {ids,cost,priority}=this;let i=ids.length;ids.push(id);cost.push(c);priority.push(p);while(i){const k=(i-1)>>1;if(!this.less(id,c,p,ids[k],cost[k],priority[k]))break;ids[i]=ids[k];cost[i]=cost[k];priority[i]=priority[k];i=k;}ids[i]=id;cost[i]=c;priority[i]=p;}
 pop(){const {ids,cost,priority}=this;const out={id:ids[0],cost:cost[0]},id=ids.pop(),c=cost.pop(),p=priority.pop();if(!ids.length)return out;let i=0;while(true){let l=i*2+1;if(l>=ids.length)break;const r=l+1;if(r<ids.length&&this.less(ids[r],cost[r],priority[r],ids[l],cost[l],priority[l]))l=r;if(!this.less(ids[l],cost[l],priority[l],id,c,p))break;ids[i]=ids[l];cost[i]=cost[l];priority[i]=priority[l];i=l;}ids[i]=id;cost[i]=c;priority[i]=p;return out;}
}
function estimate(g,a,b){const af=g.flags[a],bf=g.flags[b],ax=g.coordinates[2*a],ay=g.coordinates[2*a+1],bx=g.coordinates[2*b],by=g.coordinates[2*b+1];if(![ax,ay,bx,by].every(Number.isFinite))return 0;if(af===1&&bf===1){const rad=v=>v*Math.PI/180,lat1=rad(ax),lat2=rad(bx),dLat=lat2-lat1,dLng=rad(by-ay),h=Math.sin(dLat/2)**2+Math.cos(lat1)*Math.cos(lat2)*Math.sin(dLng/2)**2;return 6371008.8*2*Math.atan2(Math.sqrt(h),Math.sqrt(1-h));}
 if((af&bf&6)&&g.planes[a]===g.planes[b])return Math.hypot(ax-bx,ay-by);return 0;}
const lookups=new WeakMap();
function lookup(g){let m=lookups.get(g);if(!m){m=new Map(g.ids.map((v,i)=>[v,i]));lookups.set(g,m);}return m;}
function route(g,start,goal,mode,options,request){
 const algorithm=options.algorithm==='dijkstra'?'dijkstra':'astar',profile=ROUTING_PROFILES[mode]?mode:'optimal',empty={path:[],found:false,totalCost:null,visitedNodes:0,algorithm,profile,engineVersion:ROUTING_ENGINE_VERSION,arcIds:[],distanceM:null,estimatedSeconds:null,graphRevision:g.snapshotRevision??null};
 const ids=lookup(g),a=ids.get(start),b=ids.get(goal);if(a==null||b==null)return empty;if(a===b)return {...empty,path:[start],found:true,totalCost:0,distanceM:0,estimatedSeconds:0};
 const n=g.ids.length,best=new Float64Array(n);best.fill(Infinity);best[a]=0;const settled=new Uint8Array(n),prev=new Int32Array(n);prev.fill(-1);const heap=new NumericHeap(g.rank),useHeuristic=algorithm==='astar'&&!g.hasTransit,factor=profile==='optimal'?.5:1/1.4,costs=profile==='optimal'?g.optimal:g.fastest;
 const heuristic=i=>{if(!useHeuristic)return 0;const cache=request.distances??=new Float64Array(n).fill(NaN);let d=cache[i];if(Number.isNaN(d)){d=estimate(g,i,b);cache[i]=d;}return d*factor;};
 heap.push(a,0,heuristic(a));let visited=0;
 while(heap.size){const current=heap.pop(),i=current.id;if(settled[i])continue;settled[i]=1;visited++;
  if(i===b){const path=[goal],arcs=[];for(let j=b;j!==a;){const e=prev[j];if(e<0||g.destination[e]!==j)return {...empty,visitedNodes:visited};arcs.push(e);j=g.source[e];path.push(g.ids[j]);}path.reverse();arcs.reverse();let selectedCost=0,distanceM=0,estimatedSeconds=0,hasGrade=false;
   const gradeSummary={reviewedSegments:0,estimatedSegments:0,unknownSegments:0,outdoorDistanceM:0,knownGradeDistanceM:0,maxUphillPct:null};
   for(const e of arcs){selectedCost+=costs[e];distanceM+=g.distance[e];estimatedSeconds+=profile==='optimal'?g.fastest[e]:costs[e];const t=g.gradeType[e];if(t){hasGrade=true;gradeSummary.outdoorDistanceM+=g.distance[e];if(t===1||!Number.isFinite(g.grade[e]))gradeSummary.unknownSegments++;else{gradeSummary.knownGradeDistanceM+=g.distance[e];if(t===2)gradeSummary.estimatedSegments++;else gradeSummary.reviewedSegments++;gradeSummary.maxUphillPct=Math.max(gradeSummary.maxUphillPct??0,g.grade[e]*100);}}}
   if(selectedCost!==current.cost)return {...empty,visitedNodes:visited};return {...empty,path,arcIds:arcs.map(e=>g.arcIds[e]),found:true,totalCost:current.cost,visitedNodes:visited,distanceM,estimatedSeconds,...(hasGrade?{gradeSummary}:{})};
  }
  for(let e=g.offsets[i];e<g.offsets[i+1];e++){const j=g.destination[e],cost=costs[e];if(settled[j]||!Number.isFinite(cost)||(profile==='stairs_avoid'&&g.blocked[e]))continue;const next=current.cost+cost;if(next>=best[j])continue;best[j]=next;prev[j]=e;heap.push(j,next,next+heuristic(j));}
 }
 return {...empty,visitedNodes:visited};
}
export function findIndexedRoutes(g,start,goal,modes,options={}){const request={};return (modes||[]).map(m=>route(g,start,goal,m,options,request));}
export function findIndexedRoute(g,start,goal,mode='optimal',options={}){return route(g,start,goal,mode,options,{});}
