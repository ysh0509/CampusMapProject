// Analyze only live, approved and currently routable graph data; no fabricated observations.
const number=v=>typeof v==='number'?Number.isFinite(v):typeof v==='string'&&v.trim()!==''&&Number.isFinite(Number(v));
const validPositive=v=>number(v)&&Number(v)>0;
export function analyzeDashboard(t){
 const nodes=[...(t.outdoor_nodes||[]),...(t.indoor_nodes||[])], edges=[...(t.outdoor_edges||[]),...(t.indoor_edges||[]),...(t.transfer_edges||[])];
 const indexed=new Map(nodes.map(n=>[n.id,n])),connected=new Set(),errors=[],warnings=[],pathWarnings=[],outdoor=t.outdoor_nodes||[];
 for(const edge of edges){
  if(!indexed.has(edge.from_node)||!indexed.has(edge.to_node))errors.push({kind:'error',text:'연결 대상 누락: '+edge.id});
  else {connected.add(edge.from_node);connected.add(edge.to_node);}
  if(edge.from_node===edge.to_node)errors.push({kind:'error',text:'자기 연결 엣지: '+edge.id});
  if(!validPositive(edge.distance))errors.push({kind:'error',text:'거리 누락/오류: '+edge.id});
 }
 for(const n of nodes)if(!connected.has(n.id))warnings.push({kind:'warning',text:'고립 노드: '+(n.name||n.id)});
 let unknownElevation=0,estimatedElevation=0,reviewedElevation=0,unknownGrade=0,steep=0;
 for(const n of outdoor){
  if(number(n.elevation)&&['MEASURED','OSM_TAG_REVIEWED'].includes(n.elevation_quality))reviewedElevation++;
  else if(number(n.estimated_elevation)||number(n.elevation))estimatedElevation++;
  else {unknownElevation++;pathWarnings.push({kind:'warning',text:'고도 미확인: '+(n.name||n.id)});}
 }
 for(const e of t.outdoor_edges||[]){
  const gradeQuality=e.grade_quality, measured=['MEASURED','OSM_TAG_REVIEWED','REVIEWED_NODE_DELTA'].includes(gradeQuality);
  const ratio=number(e.slope_ratio)?Number(e.slope_ratio):measured&&number(e.elevation_diff)&&validPositive(e.distance)?Number(e.elevation_diff)/Number(e.distance):null;
  if(!measured||ratio===null)unknownGrade++;
  else if(Math.abs(ratio)>.3){steep++;pathWarnings.push({kind:'warning',text:'급경사 주의 '+Math.round(Math.abs(ratio)*100)+'% · '+e.id});}
  if(!Array.isArray(e.path_points)||e.path_points.length<2)pathWarnings.push({kind:'warning',text:'경로 형상 검토: '+e.id});
 }
 return {errors,warnings,pathWarnings,unknownElevation,estimatedElevation,reviewedElevation,unknownGrade,steep};
}
