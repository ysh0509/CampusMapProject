// OpenStreetMap source topology only. ODbL: © OpenStreetMap contributors.
// Never connect geometrically crossing ways without a shared source node or
// silently turn a review candidate into a public route.
import {readFile} from 'node:fs/promises';
const sourceUrl=new URL('../database/seed/dgu-seoul-campus-outdoor-osm-evidence.json',import.meta.url);
const finite=v=>typeof v==='number'&&Number.isFinite(v);
export function buildCampusOutdoorSurvey(evidence){
 if(evidence?.schemaVersion!=='DGU-CAMPUS-OUTDOOR-OSM-EVIDENCE-v1'||!Array.isArray(evidence.nodes)||!Array.isArray(evidence.ways))throw Error('Invalid campus OSM evidence');
 const raw=new Map(evidence.nodes.map(v=>[String(v.id),v])),nodes=new Map(),edges=[];
 for(const way of evidence.ways){
  const tags=way.tags||{},highway=String(tags.highway||'');
  if(tags.foot==='no'||tags.access==='private'||tags.access==='no')continue;
  for(const [ordinal,s] of (way.segments||[]).entries()){
   if(s.scope!=='INSIDE'||s.fromNode===s.toNode)continue;
   const a=raw.get(String(s.fromNode)),b=raw.get(String(s.toNode));
   if(!a||!b||![a.lon,a.lat,b.lon,b.lat,s.lengthM].every(finite)||s.lengthM<=0)throw Error('Unbound campus source segment');
   for(const n of [a,b])if(!nodes.has(String(n.id))){
     const ele=Number(n.tags?.ele);nodes.set(String(n.id),{id:String(n.id),coordinate:[n.lon,n.lat],elevationM:typeof n.tags?.ele==='string'&&n.tags.ele.trim()&&Number.isFinite(ele)?ele:null,estimatedElevationM:finite(n.coarseDemElevationM)?n.coarseDemElevationM:null,elevationQuality:n.elevationQuality??'UNKNOWN',source:'OPENSTREETMAP_NODE',reviewStatus:'REVIEW_REQUIRED'});
   }
   const incline=String(tags.incline||''),m=/^([+-]?\d+(?:\.\d+)?)%$/.exec(incline);
   const slopeRatio=m?Number(m[1])/100:null;
   edges.push({id:'osm-way-'+way.sourceId+'-'+ordinal,sourceWayId:way.sourceId,sourceVersion:way.sourceVersion,sourceUrl:way.sourceUrl,from:String(a.id),to:String(b.id),coordinates:[[a.lon,a.lat],[b.lon,b.lat]],lengthM:s.lengthM,kind:highway==='steps'?'STAIRS':'WALK',surface:tags.surface??null,inclineTag:incline||null,slopeRatio,estimatedGradeRatio:finite(s.coarseDemGradePct)&&s.lengthM>=30?s.coarseDemGradePct/100:null,elevationEligibility:s.elevationEligibility??null,gradeStatus:slopeRatio===null?'UNKNOWN_OR_DIRECTION_ONLY':'OSM_TAG_REVIEW_REQUIRED',wheelchairTag:tags.wheelchair??null,directionStatus:'PEDESTRIAN_DIRECTION_REVIEW_REQUIRED',reviewStatus:'REVIEW_REQUIRED'});
  }
 }
 const pois=(evidence.pois||[]).filter(p=>p.scope==='INSIDE').map(p=>({...p,reviewStatus:'REVIEW_REQUIRED'}));
 return {schema:'CAMPUS_OUTDOOR_SURVEY_V1',campusBoundary:evidence.campusBoundary,attribution:evidence.license,asOf:evidence.asOf,nodes:[...nodes.values()],edges,pois,officialCafeInventory:evidence.officialCafeInventory??[],elevationPolicy:evidence.elevationPolicy,activation:'NOT_APPROVED',limitations:evidence.limitations};
}
export async function loadCampusOutdoorSurvey(){return buildCampusOutdoorSurvey(JSON.parse(await readFile(sourceUrl,'utf8')));}
