const ROUTING_ENGINE_VERSION = 'ROUTING_ENGINE_V1';

export const ROUTING_PROFILES = Object.freeze({
  optimal: Object.freeze({ key: 'optimal', label: '균형 경로' }),
  fastest: Object.freeze({ key: 'fastest', label: '최소 예상 시간' }),
  stairs_avoid: Object.freeze({ key: 'stairs_avoid', label: '계단 회피' })
});

class MinHeap {
  constructor() {
    this.items = [];
  }

  get size() {
    return this.items.length;
  }

  push(value) {
    this.items.push(value);
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (compareQueueItems(this.items[parent], value) <= 0) break;
      this.items[index] = this.items[parent];
      index = parent;
    }
    this.items[index] = value;
  }

  pop() {
    if (this.items.length === 0) return null;
    const first = this.items[0];
    const last = this.items.pop();
    if (this.items.length === 0) return first;

    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      if (left >= this.items.length) break;
      let child = left;
      if (right < this.items.length && compareQueueItems(this.items[right], this.items[left]) < 0) {
        child = right;
      }
      if (compareQueueItems(last, this.items[child]) <= 0) break;
      this.items[index] = this.items[child];
      index = child;
    }
    this.items[index] = last;
    return first;
  }
}

function compareQueueItems(a, b) {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.cost !== b.cost) return a.cost - b.cost;
  return String(a.nodeId).localeCompare(String(b.nodeId));
}

function nodeFor(nodeMap, id) {
  if (!nodeMap) return null;
  return nodeMap.get(id) ?? nodeMap.get(String(id)) ?? nodeMap.get(Number(id)) ?? null;
}

function haversineMetres(a, b) {
  const toRadians = value => value * Math.PI / 180;
  const lat1 = toRadians(Number(a.lat));
  const lat2 = toRadians(Number(b.lat));
  const dLat = lat2 - lat1;
  const dLng = toRadians(Number(b.lng) - Number(a.lng));
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371008.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function estimateDistance(aId, bId, nodeMap) {
  return estimateNodeDistance(nodeFor(nodeMap, aId), nodeFor(nodeMap, bId));
}

function estimateNodeDistance(a, b) {
  if (!a || !b) return 0;

  if (a.type === 'outdoor' && b.type === 'outdoor'
      && Number.isFinite(Number(a.lat)) && Number.isFinite(Number(a.lng))
      && Number.isFinite(Number(b.lat)) && Number.isFinite(Number(b.lng))) {
    return haversineMetres(a, b);
  }

  const sameIndoorPlane = a.type === 'indoor' && b.type === 'indoor'
    && a.building_id === b.building_id && a.floor_id === b.floor_id;
  const coordinatesAreMetres = (a.coordinate_unit === 'metre' && b.coordinate_unit === 'metre')
    || (a.coordinate_space === 'BUILDING_LOCAL' && b.coordinate_space === 'BUILDING_LOCAL');
  if (sameIndoorPlane && coordinatesAreMetres
      && Number.isFinite(Number(a.x)) && Number.isFinite(Number(a.y))
      && Number.isFinite(Number(b.x)) && Number.isFinite(Number(b.y))) {
    return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y));
  }

  return 0;
}

function normalizedDistance(edge) {
  const distance = Number(edge?.distance);
  return Number.isFinite(distance) && distance >= 0 ? distance : 1;
}

function normalizedCongestion(edge) {
  const congestion = Number(edge?.congestion);
  return Number.isFinite(congestion) ? Math.min(1, Math.max(0, congestion)) : 0;
}

function edgeCost(edge, profileKey) {
  const distance = normalizedDistance(edge);
  const elevation = Number(edge?.elevation_diff) || 0;
  const explicitSlope=edge?.slope_ratio==null?NaN:Number(edge.slope_ratio);
  const slope=Number.isFinite(explicitSlope)?explicitSlope:(distance > 0 ? elevation / distance : 0);
  const edgeType = String(edge?.edgeType || 'walk').toLowerCase();
  const congestion = normalizedCongestion(edge);
  const rawPenalty=Number(edge?.restriction_penalty);
  const restrictionMultiplier=1+(Number.isFinite(rawPenalty)?Math.min(1,Math.max(0,rawPenalty)):0);

  if (profileKey === 'stairs_avoid' && (edgeType === 'stairs' || edgeType === 'escalator')) {
    return Infinity;
  }

  if (profileKey === 'fastest' || profileKey === 'stairs_avoid') {
    if (edgeType === 'subway') return 360 * restrictionMultiplier;
    let speed = 1.4;
    if (slope > 0) speed *= Math.max(0.35, 1 - slope * 0.7);
    if (slope < 0) speed *= Math.max(0.5, 1 + slope * 0.3);
    let seconds = distance / Math.max(0.5, speed);
    if (edgeType === 'stairs') seconds *= 1.8;
    return seconds * (1 + congestion * 1.5) * restrictionMultiplier;
  }

  let cost = distance;
  if (slope > 0) cost *= 1 + slope * 3;
  if (slope < 0) cost *= Math.max(0.5, 1 + slope * 1.2);
  if (edgeType === 'stairs') cost *= 2;
  return cost * (1 + congestion) * restrictionMultiplier;
}

function reconstructPath(cameFrom, start, goal) {
  const path = [goal];
  let current = goal;
  while (current !== start) {
    current = cameFrom.get(current);
    if (current === undefined) return [];
    path.push(current);
  }
  return path.reverse();
}

// Only one transit scan per request/batch; never retain state between calls,
// because congestion or topology may change between route requests.
function hasFixedCostTransit(graph) {
  for (const neighbors of graph.values()) {
    for (const neighbor of neighbors) {
      if (String(neighbor?.edge?.edgeType || '').toLowerCase() === 'subway') return true;
    }
  }
  return false;
}

export function findRoute(graphObj, start, goal, mode = 'optimal', options = {}) {
  return findRouteInternal(graphObj, start, goal, mode, options, {});
}

function findRouteInternal(graphObj, start, goal, mode, options, request) {
  const algorithm = options.algorithm === 'dijkstra' ? 'dijkstra' : 'astar';
  const profileKey = ROUTING_PROFILES[mode] ? mode : 'optimal';
  const graph = graphObj?.graph;
  const nodeMap = graphObj?.nodeMap;
  const emptyResult = {
    path: [],
    found: false,
    totalCost: null,
    visitedNodes: 0,
    algorithm,
    profile: profileKey,
    engineVersion: ROUTING_ENGINE_VERSION
  };

  const tracksArcs = graphObj?.arcMap instanceof Map||graphObj?.arcIdentityVersion==='UUID_DIRECTION_V1';
  if (tracksArcs) Object.assign(emptyResult,{arcIds:[],distanceM:null,estimatedSeconds:null,graphRevision:graphObj.snapshotRevision??null});
  if (!(graph instanceof Map) || start == null || goal == null) return emptyResult;
  const startNode = nodeFor(nodeMap, start);
  const goalNode = nodeFor(nodeMap, goal);
  if (!startNode || !goalNode) return emptyResult;
  if (start === goal) return { ...emptyResult, path: [start], found: true, totalCost: 0, ...(tracksArcs?{distanceM:0,estimatedSeconds:0}:{}) };

  const frontier = new MinHeap();
  const cameFrom = new Map();
  const bestCost = new Map([[start, 0]]);
  const settled = new Set();
  const useHeuristic = algorithm === 'astar'
    && !(request.containsFixedCostTransit ??= hasFixedCostTransit(graph));
  const heuristicFactor = profileKey === 'optimal' ? 0.5 : 1 / 1.4;
  const routeHeuristic = useHeuristic ? nodeId => {
    const cache = request.distances ??= new Map();
    let distance = cache.get(nodeId);
    if (distance === undefined) {
      distance = estimateNodeDistance(nodeFor(nodeMap, nodeId), goalNode);
      cache.set(nodeId, distance);
    }
    return distance * heuristicFactor;
  } : () => 0;
  const initialHeuristic = routeHeuristic(start);
  frontier.push({ nodeId: start, cost: 0, priority: initialHeuristic });

  while (frontier.size > 0) {
    const current = frontier.pop();
    if (!current || settled.has(current.nodeId)) continue;
    settled.add(current.nodeId);

    if (current.nodeId === goal) {
      if(!tracksArcs) {
        const path=reconstructPath(cameFrom,start,goal);
        return path.length?{...emptyResult,path,found:true,totalCost:current.cost,visitedNodes:settled.size}:{...emptyResult,visitedNodes:settled.size};
      }
      // The predecessor is the chosen directed edge, not a node-pair lookup.
      // Store one predecessor per node (instead of a second arc map).
      const path=[goal],selectedEdges=[];
      for(let cursor=goal;cursor!==start;){
        const edge=cameFrom.get(cursor);
        if(!edge||edge.to!==cursor)return {...emptyResult,visitedNodes:settled.size};
        selectedEdges.push(edge);path.push(edge.from);cursor=edge.from;
      }
      path.reverse();selectedEdges.reverse();
      const arcIds=[];
      let selectedCost=0,distanceM=0,estimatedSeconds=0;
      const gradeSummary={reviewedSegments:0,estimatedSegments:0,unknownSegments:0,outdoorDistanceM:0,knownGradeDistanceM:0,maxUphillPct:null};let hasGradeProvenance=false;
      for(const edge of selectedEdges){
        arcIds.push(edge.arcId);
        const selectedEdgeCost=edgeCost(edge,profileKey);
        selectedCost+=selectedEdgeCost;
        distanceM+=normalizedDistance(edge);
        estimatedSeconds+=profileKey==='optimal'?edgeCost(edge,'fastest'):selectedEdgeCost;
        if(edge.type==='outdoor'&&edge.grade_quality!=null){
          hasGradeProvenance=true;const len=normalizedDistance(edge);gradeSummary.outdoorDistanceM+=len;
          const grade=edge.slope_ratio!=null?Number(edge.slope_ratio):edge.elevation_diff!=null&&len>0?Number(edge.elevation_diff)/len:NaN;
          if(!Number.isFinite(grade)||['UNKNOWN','LEGACY_UNVERIFIED'].includes(edge.grade_quality)){gradeSummary.unknownSegments++;}
          else{gradeSummary.knownGradeDistanceM+=len;if(['COARSE_ESTIMATE','TOPOGRAPHIC_TIN_ESTIMATE','NATIVE_DEM_ESTIMATE'].includes(edge.grade_quality))gradeSummary.estimatedSegments++;else gradeSummary.reviewedSegments++;gradeSummary.maxUphillPct=Math.max(gradeSummary.maxUphillPct??0,grade*100);}
        }
      }
      // Do not return an internally inconsistent arc chain or cost.
      if(selectedCost!==current.cost)return {...emptyResult,visitedNodes:settled.size};
      return {...emptyResult,path,arcIds,found:true,totalCost:current.cost,visitedNodes:settled.size,distanceM,estimatedSeconds,...(hasGradeProvenance?{gradeSummary}:{})};
    }

    for (const neighbor of graph.get(current.nodeId) || []) {
      if (!neighbor || neighbor.to == null || (tracksArcs&&settled.has(neighbor.to))) continue;
      if(tracksArcs&&(!neighbor.edge?.arcId||neighbor.edge.from!==current.nodeId||neighbor.edge.to!==neighbor.to||(graphObj.arcMap&&graphObj.arcMap.get(neighbor.edge.arcId)!==neighbor.edge)))continue;
      const cost = edgeCost(neighbor.edge, profileKey);
      if (!Number.isFinite(cost)) continue;
      const nextCost = current.cost + cost;
      if (nextCost >= (bestCost.get(neighbor.to) ?? Infinity)) continue;

      bestCost.set(neighbor.to, nextCost);
      cameFrom.set(neighbor.to,tracksArcs?neighbor.edge:current.nodeId);
      const heuristic = routeHeuristic(neighbor.to);
      frontier.push({ nodeId: neighbor.to, cost: nextCost, priority: nextCost + heuristic });
    }
  }

  return { ...emptyResult, visitedNodes: settled.size };
}

export function findPath(graphObj, start, goal, mode = 'optimal') {
  return findRoute(graphObj, start, goal, mode).path;
}

export function findRoutes(graphObj, start, goal, modes, options = {}) {
  const request = {};
  return (modes || []).map(mode => findRouteInternal(graphObj, start, goal, mode, options, request));
}

// Shared scalar contract for the optional indexed worker representation.
export { edgeCost as routingEdgeCost, normalizedDistance as routingDistance, ROUTING_ENGINE_VERSION };
