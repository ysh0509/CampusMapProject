import {attachTemporaryOutdoorAreaPoint} from './outdoor-walkable-areas.js';
import {buildRoutingGraph} from './graph_manager.js';
import {pointInWalkableArea} from './walkable-areas.js';
const keys=['start','end'];
export function materializeOutdoorRequest(snapshot,selections){
 let tables=snapshot.tables;const ids={},invalid=[];
 for(const key of keys){
  const selection=selections[key];ids[key]=selection?.id??null;
  if(selection?.type==='outdoor'&&selection.point){
   const attached=attachTemporaryOutdoorAreaPoint(tables,{...selection.point,key});
   if(!attached){invalid.push(key);ids[key]=null;continue;}
   tables=attached.tables;ids[key]='out_'+attached.nodeId;
  }
 }
 const graph=buildRoutingGraph(tables,{snapshotRevision:snapshot.snapshotETag??null});
 for(const key of keys)if(ids[key]&&!graph.nodeMap.has(ids[key])){ids[key]=null;if(!invalid.includes(key))invalid.push(key);}
 return {graph,ids,invalid,tables};
}
export function tryOutdoorPoint(snapshot,selections,key,point){
 if(!keys.includes(key)||selections[key]?.type!=='outdoor'||!point||!Number.isFinite(point.lng)||!Number.isFinite(point.lat))return null;
 const changed={...selections,[key]:{type:'outdoor',id:null,point:{lng:point.lng,lat:point.lat}}},r=materializeOutdoorRequest(snapshot,changed);
 return r.invalid.includes(key)?null:{...r,selections:changed};
}
// A failed selection in a reviewed area's outer boundary or a closure must
// never silently snap to a nearby fixed point outside the excluded region.
export function outdoorPointIsProtected(tables,{lng,lat}){
 const p=[lng,lat];
 for(const a of tables.outdoor_walkable_areas||[])if(a.polygon?.type==='Polygon'&&pointInWalkableArea(p,[a.polygon.coordinates[0]]))return true;
 for(const z of tables.construction_zones||[]){const g=z.geometry,polys=g?.type==='Polygon'?[g.coordinates]:g?.type==='MultiPolygon'?g.coordinates:[];if(polys.some(r=>pointInWalkableArea(p,r)))return true;}
 return false;
}
