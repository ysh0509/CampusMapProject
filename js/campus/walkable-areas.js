// Hybrid routing: approved walkable polygons (with obstacle holes) are stored,
// not complete portal-to-portal routes. Derive only local visibility adjacency
// for the current map revision; the common route engine explores it on demand.
const EPS=1e-8;
const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
function onSegment(p,a,b){const ab=sub(b,a),ap=sub(p,a);return Math.abs(cross(ab,ap))<=EPS*Math.max(1,distance(a,b))&&p[0]>=Math.min(a[0],b[0])-EPS&&p[0]<=Math.max(a[0],b[0])+EPS&&p[1]>=Math.min(a[1],b[1])-EPS&&p[1]<=Math.max(a[1],b[1])+EPS;}
function ringState(p,ring){let inside=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[j],b=ring[i];if(onSegment(p,a,b))return 0;if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])inside=!inside;}return inside?1:-1;}
export function pointInWalkableArea(point,rings){if(!rings.length||ringState(point,rings[0])<0)return false;return rings.slice(1).every(r=>ringState(point,r)!==1);}
function intersections(a,b,c,d){const v=sub(b,a),w=sub(d,c),q=sub(c,a),den=cross(v,w);
 if(Math.abs(den)>EPS){const t=cross(q,w)/den,u=cross(q,v)/den;return t>=-EPS&&t<=1+EPS&&u>=-EPS&&u<=1+EPS?[Math.min(1,Math.max(0,t))]:[];}
 if(Math.abs(cross(q,v))>EPS)return [];
 const len=v[0]*v[0]+v[1]*v[1];if(len<EPS)return [];
 return [c,d].map(p=>((p[0]-a[0])*v[0]+(p[1]-a[1])*v[1])/len).filter(t=>t>=-EPS&&t<=1+EPS).map(t=>Math.min(1,Math.max(0,t)));
}
export function segmentInWalkableArea(a,b,rings){
 if(distance(a,b)<EPS||!pointInWalkableArea(a,rings)||!pointInWalkableArea(b,rings))return false;
 const t=[0,1];for(const ring of rings)for(let i=0,j=ring.length-1;i<ring.length;j=i++)t.push(...intersections(a,b,ring[j],ring[i]));
 t.sort((x,y)=>x-y);for(let i=1;i<t.length;i++){if(t[i]-t[i-1]<EPS)continue;const k=(t[i]+t[i-1])/2;const p=[a[0]+(b[0]-a[0])*k,a[1]+(b[1]-a[1])*k];if(!pointInWalkableArea(p,rings))return false;}return true;
}
function validRing(ring){if(!Array.isArray(ring)||ring.length<4||ring.some(p=>!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)))return false;return distance(ring[0],ring.at(-1))<EPS;}
// The cache is scoped to the immutable polygon snapshot, never to the whole
// campus route or a matrix of destination pairs. Recheck its geometry digest
// if callers replace coordinates in-place; bound temporary-point entries.
const visibilityByPolygon=new WeakMap();
function convex(ring){
 if(new Set(ring.slice(0,-1).map(p=>p.join(','))).size!==ring.length-1)return false;
 let sign=0;
 for(let i=1;i<ring.length;i++){
  const a=ring[i-1],v=sub(ring[i],a);if(distance(a,ring[i])<EPS)continue;
  for(let j=0;j<ring.length-1;j++){const c=cross(v,sub(ring[j],a));if(Math.abs(c)<=EPS)continue;const t=Math.sign(c);if(!sign)sign=t;else if(t!==sign)return false;}
 }
 return sign!==0;
}
function visibility(polygon,rings){
 const signature=JSON.stringify(rings);let cached=visibilityByPolygon.get(polygon);
 if(cached?.signature!==signature){cached={signature,convex:rings.length===1&&convex(rings[0]),pairs:new Map()};visibilityByPolygon.set(polygon,cached);}
 return (a,b)=>{
  if(distance(a,b)<EPS)return false;
  if(cached.convex)return true; // all supplied endpoints already lie in validated convex area
  const x=a.join(','),y=b.join(','),key=x<y?x+'|'+y:y+'|'+x;
  if(cached.pairs.has(key))return cached.pairs.get(key);
  if(cached.pairs.size>=20000)cached.pairs.clear();
  const yes=segmentInWalkableArea(a,b,rings);cached.pairs.set(key,yes);return yes;
 };
}
export function expandWalkableAreas(tables){
 const areas=tables.walkable_areas||[];if(!areas.length)return tables;
 const indoor_nodes=[...(tables.indoor_nodes||[])],indoor_edges=[...(tables.indoor_edges||[])],byId=new Map(indoor_nodes.map(n=>[String(n.id),n]));
 for(const area of areas){
  const rings=area.polygon?.coordinates;if(area.polygon?.type!=='Polygon'||!Array.isArray(rings)||!rings.every(validRing)||rings.reduce((n,r)=>n+r.length,0)>128)continue;
  const scale=Number(area.pixels_per_metre),width=Number(area.pixel_width),height=Number(area.pixel_height);
  if(!(scale>0&&width>0&&height>0)||!Array.isArray(area.portals)||area.portals.length<2||area.portals.length>34)continue;
  const visible=visibility(area.polygon,rings);
  const normalized=p=>[p[0]*1000/width,1000-p[1]*1000/height],vertices=[];
  const portalIds=new Set();let malformed=false;
  for(const p of area.portals){
   const node=byId.get(String(p.id));if(!node||node.floor_id!==area.floor_id||node.building_id!==area.building_id||portalIds.has(String(p.id))||!Array.isArray(p.point)||!pointInWalkableArea(p.point,rings)){malformed=true;break;}
   const xy=normalized(p.point);if(distance(xy,[Number(node.x),Number(node.y)])>1e-5){malformed=true;break;}
   portalIds.add(String(p.id));vertices.push({id:node.id,point:p.point});
  }
  if(malformed)continue;
  // Coincident boundary points reuse the existing approved portal or vertex.
  for(let r=0;r<rings.length;r++)for(let i=0;i<rings[r].length-1;i++){
   const point=rings[r][i];if(vertices.some(v=>distance(v.point,point)<EPS))continue;
   const id='area-'+area.id+'-v'+r+'-'+i,xy=normalized(point);
   vertices.push({id,point});indoor_nodes.push({id,name:'',type:'waypoint',floor_id:area.floor_id,building_id:area.building_id,x:xy[0],y:xy[1],virtual:true});
  }
  // Visibility adjacency is bounded to a single verified navigation area.
  // It is generated from approved geometry, never persisted as all-pairs routes.
  for(let i=0;i<vertices.length;i++)for(let j=i+1;j<vertices.length;j++){
   const a=vertices[i],b=vertices[j];if(!visible(a.point,b.point))continue;
   indoor_edges.push({id:'area-'+area.id+'-edge-'+i+'-'+j,from_node:a.id,to_node:b.id,distance:distance(a.point,b.point)/scale,type:'walk',direction:'bidirectional',is_bidirectional:true,congestion:area.congestion??0,restriction_penalty:0,elevation_diff:0,path_points:[normalized(a.point),normalized(b.point)],virtual:true});
  }
 }
 return {...tables,indoor_nodes,indoor_edges};
}

// A clicked position is a request-scoped portal, not an approved persisted node.
// It is usable only inside exactly one open, published walkable polygon.
export function attachTemporaryAreaPoint(tables,{floorId,x,y,key='point'}){
 if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>1000||y<0||y>1000||!/^[a-z0-9_-]{1,32}$/i.test(key))return null;
 const hits=[];
 for(const area of tables.walkable_areas||[]){
  if(String(area.floor_id)!==String(floorId)||!area.polygon?.coordinates)continue;
  const point=[x*area.pixel_width/1000,(1000-y)*area.pixel_height/1000];
  if(pointInWalkableArea(point,area.polygon.coordinates))hits.push({area,point});
 }
 if(hits.length!==1)return null;
 const {area,point}=hits[0];
 const same=area.portals.find(p=>distance(p.point,point)<1e-6);if(same)return {tables,nodeId:same.id,areaId:area.id};
 if(area.portals.length>=34)return null;
 const id='temporary-area-'+area.id+'-'+Math.round(x*1e6)+'-'+Math.round(y*1e6);
 if(tables.indoor_nodes.some(n=>String(n.id)===id))return null;
 const next={...tables,indoor_nodes:[...tables.indoor_nodes,{id,name:'지도 선택 위치',type:'waypoint',floor_id:area.floor_id,building_id:area.building_id,x,y,virtual:true}],walkable_areas:tables.walkable_areas.map(a=>a.id===area.id?{...a,portals:[...a.portals,{id,point,temporary:true}]}:a)};
 return {tables:next,nodeId:id,areaId:area.id};
}
