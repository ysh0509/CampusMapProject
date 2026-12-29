// OpenStreetMap source topology only. ODbL: © OpenStreetMap contributors.
// Never connect geometrically crossing ways without a shared source node or
// silently turn a review candidate into a public route.
import {readFile,stat} from 'node:fs/promises';
const sourceUrl=new URL('../database/seed/dgu-seoul-campus-outdoor-osm-evidence.json',import.meta.url);
const topoUrl=new URL('../database/seed/dgu-seoul-topographic-elevation-evidence.json',import.meta.url);
const footprintsUrl=new URL('../database/seed/dgu-seoul-campus-building-footprints-osm-evidence.json',import.meta.url);
const observationsUrl=new URL('../database/seed/dgu-campus-current-observations.json',import.meta.url);
const stationExtensionUrl=new URL('../database/seed/dgu-seoul-station-approach-extension-evidence.json',import.meta.url);
const stationApproachUrl=new URL('../database/seed/dgu-seoul-station-approach-evidence.json',import.meta.url);
const surroundingUrl=new URL('../database/seed/dgu-seoul-surroundings-osm-context.json',import.meta.url);
const spaceUrl=new URL('../database/seed/dgu-seoul-campus-public-space-evidence.json',import.meta.url);
const nativeDemUrl=new URL('../database/seed/dgu-seoul-native-dem-evidence.json',import.meta.url);
const finite=v=>typeof v==='number'&&Number.isFinite(v);
export function buildCampusOutdoorSurvey(evidence,topography=null,footprints=null,nativeDem=null){
 if(evidence?.schemaVersion!=='DGU-CAMPUS-OUTDOOR-OSM-EVIDENCE-v1'||!Array.isArray(evidence.nodes)||!Array.isArray(evidence.ways))throw Error('Invalid campus OSM evidence');
 const raw=new Map(evidence.nodes.map(v=>[String(v.id),v])),nodes=new Map(),edges=[];
 const topo=new Map();
 if(topography){if(topography.schemaVersion!=='DGU-SEOUL-TOPOGRAPHIC-ELEVATION-EVIDENCE-v1'||!Array.isArray(topography.nodes))throw Error('Invalid topographic elevation evidence');
  for(const node of topography.nodes){const source=raw.get(String(node.osmNodeId));if(!source||Math.abs(node.lon-source.lon)>1e-7||Math.abs(node.lat-source.lat)>1e-7||!finite(node.estimatedTopoTinElevationM)||topo.has(String(node.osmNodeId)))throw Error('Topographic elevation source-node mismatch');topo.set(String(node.osmNodeId),node);}
 }
 const native=new Map();
 if(nativeDem){if(nativeDem.schemaVersion!=='DGU-NATIVE-DEM-EVIDENCE-V1'||!Array.isArray(nativeDem.nodes))throw Error('Invalid native DEM evidence');
  for(const record of nativeDem.nodes){const source=raw.get(String(record.osmNodeId));if(!source||!finite(record.lon)||!finite(record.lat)||Math.abs(record.lon-source.lon)>1e-7||Math.abs(record.lat-source.lat)>1e-7||native.has(String(record.osmNodeId)))throw Error('Native DEM node mismatch');native.set(String(record.osmNodeId),record);}
 }
 const gradeNative=n=>nativeDem?.source?.terrainType==='DTM'&&typeof nativeDem?.source?.verticalDatum==='string'&&nativeDem.source.verticalDatum.trim()!==''&&nativeDem.source.verticalDatum.toUpperCase()!=='UNKNOWN'&&n?.gradeEligibility==='DTM_CANDIDATE_ONLY'&&finite(n.nativeDemElevationM)&&finite(n.nativePixelSpacingM)&&n.nativePixelSpacingM>0;
 for(const way of evidence.ways){
  const tags=way.tags||{},highway=String(tags.highway||'');
  if(tags.foot==='no'||tags.access==='private'||tags.access==='no')continue;
  for(const [ordinal,s] of (way.segments||[]).entries()){
   if(s.scope!=='INSIDE'||s.fromNode===s.toNode)continue;
   const a=raw.get(String(s.fromNode)),b=raw.get(String(s.toNode));
   if(!a||!b||![a.lon,a.lat,b.lon,b.lat,s.lengthM].every(finite)||s.lengthM<=0)throw Error('Unbound campus source segment');
   for(const n of [a,b])if(!nodes.has(String(n.id))){
     const ele=Number(n.tags?.ele),t=topo.get(String(n.id)),d=native.get(String(n.id));nodes.set(String(n.id),{id:String(n.id),coordinate:[n.lon,n.lat],elevationM:typeof n.tags?.ele==='string'&&n.tags.ele.trim()&&Number.isFinite(ele)?ele:null,estimatedElevationM:gradeNative(d)?d.nativeDemElevationM:(t?.estimatedTopoTinElevationM??(finite(n.coarseDemElevationM)?n.coarseDemElevationM:null)),nativeDemElevationM:finite(d?.nativeDemElevationM)?d.nativeDemElevationM:null,nativePixelSpacingM:d?.nativePixelSpacingM??null,nativeDemEligibility:d?.gradeEligibility??null,coarseDemElevationM:finite(n.coarseDemElevationM)?n.coarseDemElevationM:null,topographicEstimateM:t?.estimatedTopoTinElevationM??null,topographicSupport:t?{nearestOfficialSpot:t.nearestOfficialSpot,nearestContourSegmentSample:t.nearestContourSegmentSample,tinMaxVertexDistanceM:t.tinMaxVertexDistanceM}:null,elevationQuality:gradeNative(d)?'NATIVE_DEM_ESTIMATE':t?'SOURCE_VECTOR_TIN_ESTIMATE':n.elevationQuality??'UNKNOWN',source:'OPENSTREETMAP_NODE',reviewStatus:'REVIEW_REQUIRED'});
   }
   const incline=String(tags.incline||''),m=/^([+-]?\d+(?:\.\d+)?)%$/.exec(incline);
   const slopeRatio=m?Number(m[1])/100:null,ta=topo.get(String(a.id)),tb=topo.get(String(b.id));
   const coarse=finite(s.coarseDemGradePct)&&s.lengthM>=30?s.coarseDemGradePct/100:null;
   // Interpolated terrain is not a surveyed path grade. Screen by length
   // and nearby triangle support; never infer short ramp or stair slope.
   const na=native.get(String(a.id)),nb=native.get(String(b.id));const high=gradeNative(na)&&gradeNative(nb)&&s.lengthM>=Math.max(10,3*Math.max(na.nativePixelSpacingM,nb.nativePixelSpacingM))?(nb.nativeDemElevationM-na.nativeDemElevationM)/s.lengthM:null;
   const tin=ta&&tb&&s.lengthM>=20&&[ta,tb].every(t=>finite(t.tinMaxVertexDistanceM)&&t.tinMaxVertexDistanceM<=35)?(tb.estimatedTopoTinElevationM-ta.estimatedTopoTinElevationM)/s.lengthM:null;
   edges.push({id:'osm-way-'+way.sourceId+'-'+ordinal,sourceWayId:way.sourceId,sourceVersion:way.sourceVersion,sourceUrl:way.sourceUrl,from:String(a.id),to:String(b.id),coordinates:[[a.lon,a.lat],[b.lon,b.lat]],lengthM:s.lengthM,kind:highway==='steps'?'STAIRS':'WALK',surface:tags.surface??null,inclineTag:incline||null,slopeRatio,estimatedGradeRatio:high??tin??coarse,nativeDemGradeRatio:high,coarseDemGradeRatio:coarse,estimatedTopoGradeRatio:tin,estimatedGradeSource:high!==null?'NATIVE_DEM_ESTIMATE':tin!==null?'SOURCE_VECTOR_TIN_ESTIMATE':coarse!==null?'COARSE_DEM':null,elevationEligibility:s.elevationEligibility??null,gradeStatus:slopeRatio===null?'UNKNOWN_OR_DIRECTION_ONLY':'OSM_TAG_REVIEW_REQUIRED',wheelchairTag:tags.wheelchair??null,directionStatus:'PEDESTRIAN_DIRECTION_REVIEW_REQUIRED',reviewStatus:'REVIEW_REQUIRED'});
  }
 }
 const accessApproaches=[];
 // Narrow, specifically investigated entrance approach; not an extension
 // of the campus boundary or an invented 1F entrance connection.
 for(const way of evidence.ways.filter(w=>String(w.sourceId)==='272232101'))for(const seg of way.segments||[]){
  if(seg.scope!=='CROSSES_BOUNDARY')continue;const a=raw.get(String(seg.fromNode)),b=raw.get(String(seg.toNode));
  if(!a||!b)continue;const inside=nodes.has(String(a.id))?a:nodes.has(String(b.id))?b:null;
  if(!inside)continue;const outside=inside===a?b:a;
  accessApproaches.push({id:'NAMSAN-LOWER-OSM-APPROACH',sourceWayId:way.sourceId,sourceUrl:way.sourceUrl,sourceVersion:way.sourceVersion,from:String(inside.id),to:String(outside.id),coordinates:[[inside.lon,inside.lat],[outside.lon,outside.lat]],lengthM:seg.lengthM,insideLengthM:seg.insideLengthM,label:'남산학사 하부 접근 후보 (1층 문 미확정)',kind:'WALK',scope:'NARROW_ACCESS_APPROACH_REVIEW_REQUIRED',outsideElevationM:topo.get(String(outside.id))?.estimatedTopoTinElevationM??outside.coarseDemElevationM??null,roadviewEvidence:'https://map.naver.com/p/search/동국대학교%20남산학사/place/21052289?p=FBNFbA-vpWfx1ykcrTMYRA,108.57,10,80,Float'});
 }
 const pois=(evidence.pois||[]).filter(p=>p.scope==='INSIDE').map(p=>({...p,reviewStatus:'REVIEW_REQUIRED'}));
 return {schema:'CAMPUS_OUTDOOR_SURVEY_V1',campusBoundary:evidence.campusBoundary,attribution:evidence.license,asOf:evidence.asOf,nodes:[...nodes.values()],edges,pois,accessApproaches,buildingFootprints:footprints?.schemaVersion==='DGU-CAMPUS-BUILDING-FOOTPRINT-CANDIDATES-v1'?footprints.footprints:[],officialCafeInventory:evidence.officialCafeInventory??[],elevationPolicy:evidence.elevationPolicy,topographicElevation:topography?{source:topography.source,confidence:topography.confidence,method:topography.method,limits:topography.limits}:null,nativeDemSource:nativeDem?.source??null,activation:'NOT_APPROVED',limitations:evidence.limitations};
}
let cachedSurvey=null;
export async function loadCampusOutdoorSurvey(){
 const files=[sourceUrl,topoUrl,footprintsUrl,observationsUrl,nativeDemUrl,spaceUrl,stationApproachUrl,stationExtensionUrl];
 const stamp=await Promise.all(files.map(p=>stat(p).then(s=>s.size+':'+s.mtimeMs).catch(e=>{if(e.code==='ENOENT')return 'missing';throw e;})));
 const key=stamp.join('|');if(cachedSurvey?.key===key)return cachedSurvey.promise;
 const optional=p=>readFile(p,'utf8').catch(e=>{if(e.code==='ENOENT')return null;throw e;});
 const promise=Promise.all([readFile(sourceUrl,'utf8'),optional(topoUrl),optional(footprintsUrl),optional(observationsUrl),optional(nativeDemUrl),readFile(spaceUrl,'utf8'),readFile(stationApproachUrl,'utf8'),readFile(stationExtensionUrl,'utf8')]).then(([raw,topo,buildings,observations,native,spaces,stationApproaches,stationExtension])=>({...buildCampusOutdoorSurvey(JSON.parse(raw),topo?JSON.parse(topo):null,buildings?JSON.parse(buildings):null,native?JSON.parse(native):null),observations:observations?JSON.parse(observations).issues:[],publicSpaces:validatedAdminSpaces(JSON.parse(spaces)),stationApproaches:[...validateStationApproaches(JSON.parse(stationApproaches)),...validateStationApproaches(JSON.parse(stationExtension))]}));
 cachedSurvey={key,promise};try{return await promise;}catch(e){if(cachedSurvey?.promise===promise)cachedSurvey=null;throw e;}
}

// Display-only public OSM background. Deliberately omit private observations,
// candidate review state, elevation, user geometry, database IDs and bindings.
export function projectCampusMapContext(survey,spaces=null,surrounding=null){
 const boundary=survey.campusBoundary?.geometry;
 if(!boundary||!['Polygon','MultiPolygon'].includes(boundary.type))throw Error('Public OSM boundary geometry missing');
 return {schema:'DGU_LOCAL_REFERENCE_MAP_V1',source:'OPENSTREETMAP_PUBLIC_REFERENCE',routingEligible:false,asOf:survey.asOf,attribution:'© OpenStreetMap contributors (ODbL)',
  boundary,footprints:(survey.buildingFootprints||[]).map(f=>({geometry:f.geometry,name:typeof f.name==='string'?f.name.slice(0,160):null})),
  publicSpaces:projectPublicSpaces(spaces),surrounding:projectSurroundingContext(surrounding),
  paths:(survey.edges||[]).map(e=>({coordinates:e.coordinates,kind:e.kind==='STAIRS'?'STAIRS':'WALK'}))};
}
function validatedAdminSpaces(spaces){projectPublicSpaces(spaces);return spaces.areas.map(a=>({name:a.name,kind:a.kind,geometry:a.geometry,source:a.source,officialEvidence:a.officialEvidence,routingEligible:false}));}
function projectPublicSpaces(spaces){
 if(!spaces)return [];
 if(spaces.schemaVersion!=='DGU-CAMPUS-PUBLIC-SPACE-EVIDENCE-V1'||!Array.isArray(spaces.areas))throw Error('Invalid campus public space evidence');
 const kinds=new Set(['PLAZA','SPORTS_FIELD','SPORTS_COURT']);
 return spaces.areas.map(a=>{
  if(!kinds.has(a.kind)||a.routingEligible!==false||typeof a.name!=='string'||a.geometry?.type!=='Polygon'||!Array.isArray(a.geometry.coordinates)||!a.geometry.coordinates.length)throw Error('Invalid public space record');
  for(const ring of a.geometry.coordinates){if(!Array.isArray(ring)||ring.length<4||ring.some(p=>!Array.isArray(p)||p.length!==2||!p.every(finite)||Math.abs(p[0])>180||Math.abs(p[1])>90)||ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])throw Error('Invalid public space ring');}
  return {name:a.name.slice(0,160),kind:a.kind,geometry:a.geometry,routingEligible:false};
 });
}
function projectSurroundingContext(v){
 if(!v)return null;if(v.schemaVersion!=='DGU-SURROUNDING-OSM-REFERENCE-V1'||v.routingEligible!==false)throw Error('Invalid surrounding map evidence');
 const p=x=>Array.isArray(x)&&x.length===2&&x.every(finite)&&Math.abs(x[0])<=180&&Math.abs(x[1])<=90;
 if(v.roads.length>2000||v.buildings.length>2000||v.stations.length>30||v.entrances.length>100||(v.landmarks?.length??0)>30)throw Error('Surrounding map size');
 const roads={MAJOR:[],LOCAL:[],WALK:[]};
 for(const r of v.roads){if(!Object.hasOwn(roads,r.kind)||!r.lines.every(l=>l.length>=2&&l.every(p)))throw Error('Invalid surrounding road geometry');roads[r.kind].push(...r.lines);}
 const rings=v.buildings.map(b=>b.ring);if(!rings.every(r=>r.length>=4&&r.every(p)&&r[0].every((c,i)=>c===r.at(-1)[i])))throw Error('Invalid surrounding building ring');
 const point=r=>{if(!p(r.coordinate)||typeof r.name!=='string')throw Error('Invalid surrounding point');return {name:r.name.slice(0,100),coordinate:r.coordinate};};
 if(v.coverage&&(!p(v.coverage.center)||!finite(v.coverage.radiusM)||v.coverage.radiusM<=0||v.coverage.radiusM>2000))throw Error('Invalid coverage radius');
 return {routingEligible:false,bounds:v.bounds,roads,buildingPolygons:rings,stations:v.stations.map(point),entrances:v.entrances.map(point),coverage:v.coverage??null,landmarks:(v.landmarks||[]).map(point)};
}
let contextCache=null;
export async function loadCampusMapContext(){
 const paths=[sourceUrl,footprintsUrl,spaceUrl,surroundingUrl];const stamp=(await Promise.all(paths.map(p=>stat(p)))).map(s=>s.size+':'+s.mtimeMs).join('|');
 if(contextCache?.stamp===stamp)return contextCache.promise;
 const promise=Promise.all(paths.map(p=>readFile(p,'utf8'))).then(([raw,foot,spaces,surrounding])=>projectCampusMapContext(buildCampusOutdoorSurvey(JSON.parse(raw),null,JSON.parse(foot),null),JSON.parse(spaces),JSON.parse(surrounding)));
 contextCache={stamp,promise};try{return await promise;}catch(e){if(contextCache?.promise===promise)contextCache=null;throw e;}
}

export function validateStationApproaches(evidence){
 if(evidence.schemaVersion!=='DGU-STATION-APPROACH-EVIDENCE-V1'||!Array.isArray(evidence.routes))throw Error('Invalid station approach evidence');
 for(const r of evidence.routes){
  if(!r.noInventedStationConnector||r.routeStatus!=='FIELD_REVIEW_REQUIRED'||r.nodes.length!==r.edges.length+1||r.nodes[0].id!==r.startNodeId||r.nodes.at(-1).id!==r.campusAnchorId||(r.stationExit.sourceNodeId===r.startNodeId?(r.stationExitBinding!=='EXACT_OSM_SHARED_NODE'||r.unconnectedExitGapM!==0||!r.sharedApproachId||JSON.stringify(r.stationExit.coordinate)!==JSON.stringify(r.nodes[0].coordinate)):r.stationExitBinding==='EXACT_OSM_SHARED_NODE')||r.edges.length>128||new Set(r.nodes.map(n=>n.id)).size!==r.nodes.length)throw Error('Invalid station approach topology');
  for(let i=0;i<r.edges.length;i++){const e=r.edges[i];if(e.from!==r.nodes[i].id||e.to!==r.nodes[i+1].id||JSON.stringify(e.coordinates)!==JSON.stringify([r.nodes[i].coordinate,r.nodes[i+1].coordinate])||e.tags?.area==='yes'||!['WALK','STAIRS'].includes(e.kind)||!finite(e.lengthM)||e.lengthM<=0)throw Error('Invalid station segment');}
 }
 return evidence.routes;
}
