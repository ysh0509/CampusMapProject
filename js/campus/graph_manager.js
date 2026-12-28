/** Build the common directed graph from an approved campus snapshot. */
import { loadCampusSnapshot } from './local-data.js';
import {expandWalkableAreas} from './walkable-areas.js';
import {expandOutdoorWalkableAreas} from './outdoor-walkable-areas.js';

function pathLength(pathPoints) {
  if (!pathPoints?.length) return null;
  const toLL = p => Array.isArray(p) && p.length >= 2 ? {lat:Number(p[0]),lng:Number(p[1])}
    : p && p.lat != null && p.lng != null ? {lat:Number(p.lat),lng:Number(p.lng)} : null;
  let distance = 0;
  for (let i=1;i<pathPoints.length;i += 1) {
    const a=toLL(pathPoints[i-1]),b=toLL(pathPoints[i]);
    if (a&&b) distance+=Math.sqrt((a.lat-b.lat)**2+(a.lng-b.lng)**2);
  }
  return distance*111000;
}

function physicalEdgeId(edge) {
  if (edge.id == null || String(edge.id).length === 0) throw new Error('Routing edge identity missing');
  return String(edge.id);
}

export function buildRoutingGraph(tables, {indoorOnly=false,snapshotRevision=null}={}) {
  tables=expandWalkableAreas(tables);if(!indoorOnly)tables=expandOutdoorWalkableAreas(tables);
  const nodeMap = new Map(), graph = new Map(), arcMap = new Map();
  // Store arrays only for ambiguous pairs; the adjacency/arcMap already
  // describe unique pairs without another array allocation.
  const nodeDegreeMap = new Map();
  const physicalIds = new Set();
  function addNode(n, indoor) {
    if(n.id==null||String(n.id).length===0)throw new Error('Routing node identity missing');
    const id=(indoor?'in_':'out_')+n.id;
    if (nodeMap.has(id)) throw new Error('Duplicate routing node identity');
    nodeMap.set(id,indoor
      ? {id,raw_id:n.id,name:n.name,type:'indoor',x:Number(n.x),y:Number(n.y),building_id:n.building_id,floor_id:n.floor_id,coordinate_space:n.coordinate_space,coordinate_unit:n.coordinate_unit,virtual:n.virtual===true}
      : {id,raw_id:n.id,name:n.name,type:'outdoor',lat:Number(n.lat),lng:Number(n.lng),elevation:n.elevation??null,estimated_elevation:n.estimated_elevation??null,elevation_quality:n.elevation_quality??null,accessibility_status:n.accessibility_status??null,...(n.virtual===true?{virtual:true}:{})});
  }
  if (!indoorOnly) for(const n of tables.outdoor_nodes||[]) addNode(n,false);
  for(const n of tables.indoor_nodes||[]) addNode(n,true);

  function addArc(edge) {
    if (!graph.has(edge.from)) graph.set(edge.from,[]);
    graph.get(edge.from).push({to:edge.to,edge});
    arcMap.set(edge.arcId,edge);
    nodeDegreeMap.set(edge.from,(nodeDegreeMap.get(edge.from)||0)+1);
    nodeDegreeMap.set(edge.to,(nodeDegreeMap.get(edge.to)||0)+1);
  }
  function addEdge(e,type) {
    const edgeId=physicalEdgeId(e);
    if(physicalIds.has(edgeId)) throw new Error('Duplicate physical routing edge identity');
    physicalIds.add(edgeId);
    const prefix=type==='indoor'?'in_':'out_';
    const transferFromIndoor=e.from_node!=null?String(e.from_node)===String(e.indoor_node_id):e.direction==='indoor_to_outdoor';
    const from=type==='transfer'?(transferFromIndoor?'in_'+e.indoor_node_id:'out_'+e.outdoor_node_id):prefix+e.from_node;
    const to=type==='transfer'?(transferFromIndoor?'out_'+e.outdoor_node_id:'in_'+e.indoor_node_id):prefix+e.to_node;
    if(!nodeMap.has(from)||!nodeMap.has(to)) throw new Error('Routing edge endpoint missing from snapshot');
    const fromNode=nodeMap.get(from),toNode=nodeMap.get(to);
    const rawDistance=type==='transfer'?e.cost:e.distance;
    const bidirectional=e.direction==='bidirectional'||(!e.direction&&e.is_bidirectional);
    const direction=e.direction||(e.is_bidirectional===false?'forward':'bidirectional');
    const edge={
      edgeId,arcId:edgeId+':F',from,to,type,edgeType:e.type||'walk',
      distance:rawDistance!=null?Number(rawDistance):(pathLength(e.path_points)??1),
      congestion:e.congestion??null,restriction_penalty:e.restriction_penalty??0,
      direction,path_points:type==='transfer'?null:(e.path_points??null),
      elevation_diff:e.virtual===true&&type==='outdoor'?null:e.elevation_diff??((typeof fromNode.elevation==='number'&&typeof toNode.elevation==='number')?toNode.elevation-fromNode.elevation:null),slope_ratio:e.slope_ratio??null,
      accessible:e.accessible,accessibility_status:e.accessibility_status??null,grade_quality:e.grade_quality??null,shared_structure_link_id:e.shared_structure_link_id??null,connector_class:e.connector_class??null
    };
    addArc(edge);
    if(bidirectional||direction==='bidirectional')addArc({...edge,arcId:edgeId+':R',from:to,to:from,elevation_diff:edge.elevation_diff==null?null:-edge.elevation_diff,slope_ratio:edge.slope_ratio==null?null:-Number(edge.slope_ratio),path_points:edge.path_points?edge.path_points.slice().reverse():null});
  }
  if(!indoorOnly)for(const e of tables.outdoor_edges||[])addEdge(e,'outdoor');
  for(const e of tables.indoor_edges||[])addEdge(e,'indoor');
  if(!indoorOnly)for(const e of tables.transfer_edges||[])addEdge(e,'transfer');
  // Stable per-origin traversal regardless of source row order. Equal-cost
  // parallel arcs choose lexical physical UUID + direction.
  for(const neighbors of graph.values())if(neighbors.length>1)neighbors.sort((a,b)=>a.edge.arcId<b.edge.arcId?-1:a.edge.arcId>b.edge.arcId?1:0);
  // Do not infer a selected physical arc from a node pair that is ambiguous.
  // Legacy node-pair access is constructed on demand, preserving physical
  // arc insertion order and the exact ambiguous-pair rejection contract.
  let pairIndex=null;
  function pairs(){
    if(pairIndex)return pairIndex;
    const edgeMap=new Map(),parallelArcs=new Map();
    for(const edge of arcMap.values()){
      const key=edge.from+'-'+edge.to,parallel=parallelArcs.get(key);
      if(parallel)parallel.push(edge.arcId);
      else if(edgeMap.has(key)){parallelArcs.set(key,[edgeMap.get(key).arcId,edge.arcId]);edgeMap.delete(key);}
      else edgeMap.set(key,edge);
    }
    return pairIndex={edgeMap,parallelArcs};
  }
  return {graph,nodeMap,arcMap,nodeDegreeMap,snapshotRevision,get edgeMap(){return pairs().edgeMap;},get parallelArcs(){return pairs().parallelArcs;}};
}

export async function loadGraph(snapshot=null) {
  const data=snapshot||await loadCampusSnapshot();
  return buildRoutingGraph(data.tables,{snapshotRevision:data.snapshotETag??null});
}

/**
 * Worker transport contains routing scalars and identifiers, never duplicate
 * reverse geometry, renderer lookup maps, or search/display metadata.
 * Main-thread arcMap remains authoritative for rendering the returned IDs.
 */
export function makeRoutingWorkerGraph(graphObj) {
  const nodeMap=new Map();
  for(const [key,node] of graphObj.nodeMap)nodeMap.set(key,{
    type:node.type,lat:node.lat,lng:node.lng,x:node.x,y:node.y,
    building_id:node.building_id,floor_id:node.floor_id,
    coordinate_space:node.coordinate_space,coordinate_unit:node.coordinate_unit
  });
  const graph=new Map();
  for(const [from,neighbors] of graphObj.graph){
    graph.set(from,neighbors.map(({to,edge})=>({to,edge:{
      arcId:edge.arcId,from:edge.from,to:edge.to,
      distance:edge.distance,elevation_diff:edge.elevation_diff,slope_ratio:edge.slope_ratio,edgeType:edge.edgeType,type:edge.type,grade_quality:edge.grade_quality,accessibility_status:edge.accessibility_status,
      congestion:edge.congestion,restriction_penalty:edge.restriction_penalty
    }})));
  }
  return {graph,nodeMap,arcIdentityVersion:'UUID_DIRECTION_V1',snapshotRevision:graphObj.snapshotRevision??null};
}
