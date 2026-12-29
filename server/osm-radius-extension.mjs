import {readFile} from 'node:fs/promises';
import {extendOsmAdvisory} from '../js/campus/osm-radius-graph.js';
const uri=new URL('../database/seed/dgu-starbucks-radius-extension-evidence.json',import.meta.url);
const rad=Math.PI/180;
function distance(a,b){const dp=(b[1]-a[1])*rad,dl=(b[0]-a[0])*rad,h=Math.sin(dp/2)**2+Math.cos(a[1]*rad)*Math.cos(b[1]*rad)*Math.sin(dl/2)**2;return 6371000*2*Math.asin(Math.min(1,Math.sqrt(h)));}
const deny=new Set(['private','no','customers','permit','destination','delivery','agricultural','forestry','restricted']);
const allowed=new Set(['footway','pedestrian','path','steps','residential','living_street']);
const eligible=t=>allowed.has(t.highway)&&!deny.has(t.access)&&!deny.has(t.foot)&&!t.construction&&!t.proposed&&!t.indoor&&t.area!=='yes'&&!['yes','-1'].includes(t['oneway:foot']);
const orient=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const intersects=(a,b,ring)=>ring.slice(1).some((q,i)=>{const p=ring[i];return orient(a,b,p)*orient(a,b,q)<0&&orient(p,q,a)*orient(p,q,b)<0;});
function inside(p,ring){let hit=false;for(let i=1;i<ring.length;i++){const a=ring[i-1],b=ring[i];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])hit=!hit;}return hit;}
const hold=[[127.0025,37.5574],[127.0101,37.5574],[127.0101,37.5595],[127.0025,37.5595],[127.0025,37.5574]];
export function buildRadiusExtension(base,evidence,campusRing){
 if(evidence.schemaVersion!=='DGU-STARBUCKS-RADIUS-EVIDENCE-v1'||evidence.scope.radiusM!==800)throw Error('Invalid radius evidence');
 const old=new Map(base.tables.outdoor_nodes.map(n=>[n.sourceNodeId,n])),ids=new Set(base.tables.outdoor_edges.map(e=>e.id)),nodes=[],edges=[];
 for(const [id,n] of Object.entries(evidence.nodes)){
  const [lng,lat]=n.coordinate;
  if(!Number.isFinite(lng)||!Number.isFinite(lat)||distance(n.coordinate,evidence.scope.center)>801||lng>=127.0025&&lat>=37.5574&&lat<=37.5595)throw Error('Radius node outside allowed scope');
  const o=old.get(id);if(o){if(o.lng!==lng||o.lat!==lat)throw Error('Source identity conflict');}
  else nodes.push([id,lat,lng]);
 }
 for(const [way,a,b] of evidence.edges){
  const w=evidence.ways[way],n=evidence.nodes[a],m=evidence.nodes[b],id='osm-'+way+'-'+[a,b].sort().join('-');
  if(!w||!n||!m||!eligible(w.tags)||!w.nodeIds.some((v,i)=>v===a&&w.nodeIds[i+1]===b)||ids.has(id))throw Error('Radius segment does not bind source');
  const mixed=['residential','living_street'].includes(w.tags.highway),type=w.tags.highway==='steps'?'stairs':w.tags.footway==='crossing'?'crosswalk':'walk';
  const p=n.coordinate,q=m.coordinate,mid=[(p[0]+q[0])/2,(p[1]+q[1])/2];
  if(!campusRing||inside(mid,campusRing)||intersects(p,q,campusRing)||intersects(p,q,hold)||inside(p,campusRing)&&!old.has(a)||inside(q,campusRing)&&!old.has(b))throw Error('Radius edge crosses campus or held area');
  const d=distance(n.coordinate,m.coordinate);if(d<.05||d>500)throw Error('Invalid radius edge length');
  ids.add(id);edges.push([way,w.version,a,b,Math.round(d*1000)/1000,type,mixed]);
 }
 for(const s of evidence.stores){const n=evidence.nodes[s.waypointNodeId];if(!n||s.entranceVerified!==false||distance(s.coordinate,evidence.scope.center)>801||Math.abs(distance(s.coordinate,n.coordinate)-s.straightLineGapM)>.5)throw Error('Store waypoint evidence mismatch');}
 return {schema:'DGU_RADIUS_GRAPH_V1',asOf:evidence.asOf,source:evidence.source,scope:evidence.scope,stores:evidence.stores,nodes,edges};
}
export async function readRadiusExtension(base){const campus=JSON.parse(await readFile(new URL('../database/seed/dgu-seoul-campus-outdoor-osm-evidence.json',import.meta.url),'utf8'));return buildRadiusExtension(base,JSON.parse(await readFile(uri,'utf8')),campus.campusBoundary.geometry.coordinates[0]);}
export async function readExpandedOsmAdvisory(base){return extendOsmAdvisory(base,await readRadiusExtension(base));}
