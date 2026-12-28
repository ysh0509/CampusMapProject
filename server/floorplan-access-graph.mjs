// Exact line subdivision for review-only room access candidates.
// No node or edge is authorized here. The source graph remains in the
// CORRIDOR features; replacement segments preserve its exact polyline.
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const same=(a,b)=>dist(a,b)<1e-7;
const length=ps=>ps.slice(1).reduce((v,p,i)=>v+dist(ps[i],p),0);
function project(point,a,b){
 const dx=b[0]-a[0],dy=b[1]-a[1],d=dx*dx+dy*dy;
 if(d<=1e-12)return null;
 const t=Math.max(0,Math.min(1,((point[0]-a[0])*dx+(point[1]-a[1])*dy)/d));
 return {t,point:[a[0]+dx*t,a[1]+dy*t]};
}
function boundaryDistance(p,poly){
 let best=Infinity;
 for(let i=1;i<poly.length;i++){const v=project(p,poly[i-1],poly[i]);if(v)best=Math.min(best,dist(p,v.point));}
 if(poly.length>2&&!same(poly[0],poly.at(-1))){const v=project(p,poly.at(-1),poly[0]);if(v)best=Math.min(best,dist(p,v.point));}
 return best;
}
export function expandRoomAccessGraph({nodes,edges,features,accessCandidates,width}){
 const resultNodes=[...nodes],resultEdges=[],rejected=[],accepted=[];
 const occupiedNodeKeys=new Set(nodes.map(n=>n.id)),occupiedEdgeKeys=new Set(edges.map(e=>e.id));
 const lookup=new Map(edges.map(e=>[e.id,e]));
 const rooms=new Map(),doors=new Map();
 features.forEach((f,ordinal)=>{const id=f.evidence?.sourceId;if(!id)return;const m=f.kind==='ROOM_BOUNDARY'?rooms:f.kind==='DOOR'?doors:null;if(m)m.set(id,{...f,ordinal});});
 const byEdge=new Map(),usedDoors=new Set();
 for(const a of accessCandidates){
  const room=rooms.get(a.roomId),door=doors.get(a.doorId),e=lookup.get(a.toEdge);
  if(!room||!door||!e||usedDoors.has(a.doorId)){rejected.push({id:a.id,reason:'MISSING_OR_DUPLICATE_FEATURE'});continue;}
  const start=a.points[0],end=a.points.at(-1),doorMid=door.points.reduce((acc,p)=>[acc[0]+p[0]/door.points.length,acc[1]+p[1]/door.points.length],[0,0]);
  if(dist(start,doorMid)>2||boundaryDistance(start,room.points)>Math.max(10,width*.012)){rejected.push({id:a.id,reason:'DOOR_ROOM_BOUNDARY_MISMATCH'});continue;}
  let best=null,offset=0;
  for(let i=1;i<e.points.length;i++){const seg=dist(e.points[i-1],e.points[i]);const p=project(end,e.points[i-1],e.points[i]);if(p){const distance=dist(end,p.point);if(!best||distance<best.distance)best={...p,distance,offset:offset+p.t*seg,segment:i-1};}offset+=seg;}
  if(!best||best.distance>1.5||dist(start,best.point)<3||dist(start,best.point)>Math.max(35,width*.055)+1.5){rejected.push({id:a.id,reason:'INVALID_PROJECTION'});continue;}
  // Bind the claimed segment; at a shared polyline vertex, the adjacent
  // segment also legitimately describes the same position.
  if(Number.isInteger(a.sourceSegment)&&Math.abs(a.sourceSegment-best.segment)>1){rejected.push({id:a.id,reason:'SOURCE_SEGMENT_MISMATCH'});continue;}
  usedDoors.add(a.doorId);const group=byEdge.get(e.id)||[];group.push({a,room,door,start,projected:best});byEdge.set(e.id,group);
 }
 const reserve=(used,base)=>{let i=0,id=base;while(used.has(id))id=base+'-'+(++i);used.add(id);return id;};
 for(const edge of edges){
  const group=byEdge.get(edge.id);if(!group?.length){resultEdges.push(edge);continue;}
  const endLength=length(edge.points),splits=[];
  const vertexOffsets=[0];for(let i=1;i<edge.points.length;i++)vertexOffsets.push(vertexOffsets.at(-1)+dist(edge.points[i-1],edge.points[i]));
  group.sort((a,b)=>a.projected.offset-b.projected.offset||a.a.id.localeCompare(b.a.id));
  for(const p of group){
   const pos=p.projected;let junction;
   if(pos.offset<.1)junction={id:edge.from,point:edge.points[0],offset:0};
   else if(endLength-pos.offset<.1)junction={id:edge.to,point:edge.points.at(-1),offset:endLength};
   else if(splits.length&&Math.abs(splits.at(-1).offset-pos.offset)<.1)junction=splits.at(-1);
   else{junction={id:reserve(occupiedNodeKeys,'access-junction-'+edge.id+'-'+(splits.length+1)),point:pos.point,offset:pos.offset};splits.push(junction);resultNodes.push({id:junction.id,kind:'INTERSECTION',point:junction.point,confidence:edge.confidence,evidence:{method:'EXACT_SOURCE_EDGE_SUBDIVISION',sourceEdgeId:edge.id,offsetPx:pos.offset,reviewOnly:true}});}
   const doorId=reserve(occupiedNodeKeys,'room-door-'+p.a.doorId);
   resultNodes.push({id:doorId,kind:'ROOM_DOOR',point:p.start,confidence:p.a.confidence,roomFeatureOrdinal:p.room.ordinal,evidence:{method:'ROOM_ACCESS_PROPOSAL',accessId:p.a.id,roomId:p.a.roomId,doorId:p.a.doorId,reviewOnly:true}});
   const ps=[p.start,...p.a.points.slice(1,-1),junction.point];
   resultEdges.push({id:reserve(occupiedEdgeKeys,'room-access-'+p.a.id),from:doorId,to:junction.id,points:ps,lengthPx:length(ps),confidence:p.a.confidence,evidence:{method:'ROOM_ACCESS_PROPOSAL',sourceEdgeId:edge.id,accessId:p.a.id,roomId:p.a.roomId,doorId:p.a.doorId,reviewOnly:true}});
   accepted.push({id:p.a.id,roomFeatureOrdinal:p.room.ordinal,doorNodeKey:doorId,junctionNodeKey:junction.id});
  }
  if(!splits.length){resultEdges.push(edge);continue;}
  const cuts=[{id:edge.from,point:edge.points[0],offset:0},...splits,{id:edge.to,point:edge.points.at(-1),offset:endLength}];
  let total=0;
  for(let i=1;i<cuts.length;i++){
   const a=cuts[i-1],b=cuts[i];const ps=[a.point];
   for(let k=1;k<edge.points.length-1;k++)if(vertexOffsets[k]>a.offset+1e-7&&vertexOffsets[k]<b.offset-1e-7&&!same(ps.at(-1),edge.points[k]))ps.push(edge.points[k]);
   if(!same(ps.at(-1),b.point))ps.push(b.point);
   if(ps.length<2)throw Error('Zero-length split segment');
   const len=length(ps);total+=len;resultEdges.push({...edge,id:reserve(occupiedEdgeKeys,'split-'+edge.id+'-'+i),from:a.id,to:b.id,points:ps,lengthPx:len,evidence:{method:'EXACT_SOURCE_EDGE_SUBDIVISION',sourceEdgeId:edge.id,sourceEvidence:edge.evidence,sourceOffsetsPx:[a.offset,b.offset],reviewOnly:true}});
  }
  if(Math.abs(total-endLength)>1e-6*Math.max(1,endLength))throw Error('Subdivision changed original corridor length');
 }
 return {nodes:resultNodes,edges:resultEdges,accepted,rejected};
}
