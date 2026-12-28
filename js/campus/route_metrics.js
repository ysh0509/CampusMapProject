const WALKING_SPEED_MPS = 1.4;

function finiteNonNegative(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

export function calculateMovementMetrics(edge) {
  const horizontalDistanceM = finiteNonNegative(
    edge?.horizontal_distance_m ?? edge?.distance_m ?? edge?.distance,
    0
  );
  const explicitGrade=edge?.slope_ratio==null?NaN:Number(edge.slope_ratio);
  const elevationDiffM = Number.isFinite(explicitGrade)?explicitGrade*horizontalDistanceM:Number.isFinite(Number(edge?.elevation_diff_m ?? edge?.elevation_diff))
    ? Number(edge.elevation_diff_m ?? edge.elevation_diff)
    : 0;
  const movementDistanceM = Math.hypot(horizontalDistanceM, elevationDiffM);
  const grade = horizontalDistanceM > 0 ? elevationDiffM / horizontalDistanceM : 0;
  return { horizontalDistanceM, elevationDiffM, movementDistanceM, grade,gradeQuality:edge?.grade_quality??null };
}

/** Tobler hiking function: direction-aware walking speed in metres/second. */
export function estimateWalkingSpeedMps(grade) {
  const speedKph = 6 * Math.exp(-3.5 * Math.abs(Number(grade) + 0.05));
  return Math.max(0.35, Math.min(1.9, speedKph / 3.6));
}

export function calculateRouteEdgeCost(edge, profile = 'balanced') {
  const metrics = calculateMovementMetrics(edge);
  const edgeType = String(edge?.edgeType ?? edge?.kind ?? 'walk').toLowerCase();
  const congestion = Math.min(1, finiteNonNegative(edge?.congestion, 0));
  const accessible = edge?.accessible !== false;

  if (profile === 'accessible' && (!accessible || edgeType === 'stairs')) {
    return { ...metrics, cost: Infinity, blockedReason: 'ACCESSIBILITY_RESTRICTION' };
  }

  const speedMps = edgeType === 'elevator'
    ? WALKING_SPEED_MPS
    : estimateWalkingSpeedMps(metrics.grade);
  const baseSeconds = metrics.movementDistanceM / speedMps;
  const typeFactor = edgeType === 'stairs' ? 1.65
    : edgeType === 'escalator' ? 1.2
      : edgeType === 'crosswalk' ? 1.1 : 1;
  const congestionFactor = 1 + congestion * 0.8;
  const uphillEffortM = Math.max(0, metrics.elevationDiffM) * 8;
  const downhillRiskM = Math.max(0, -metrics.elevationDiffM) * 1.5;

  let cost;
  if (profile === 'shortest') cost = metrics.movementDistanceM;
  else if (profile === 'fastest') cost = baseSeconds * typeFactor * congestionFactor;
  else if (profile === 'low_effort' || profile === 'accessible') {
    cost = metrics.movementDistanceM + uphillEffortM + downhillRiskM;
    cost *= typeFactor * congestionFactor;
  } else {
    const timeEquivalentM = baseSeconds * WALKING_SPEED_MPS;
    cost = timeEquivalentM * 0.65
      + (metrics.movementDistanceM + uphillEffortM + downhillRiskM) * 0.35;
    cost *= typeFactor * congestionFactor;
  }

  return {
    ...metrics,
    speedMps,
    estimatedSeconds: baseSeconds * typeFactor * congestionFactor,
    typeFactor,
    congestionFactor,
    cost,
    blockedReason: null
  };
}


/**
 * Resolve the exact directed arc chosen by the route engine. A node pair alone
 * is only safe when there is one matching forward arc; no reverse lookup and
 * no arbitrary choice among parallel edges. Current graph identity must match.
 */
export function routeArcAt(route, graphObj, index) {
  const path = Array.isArray(route) ? route : route?.path;
  if(!path || index<0 || index>=path.length-1)return null;
  const from=path[index],to=path[index+1];
  if(!Array.isArray(route)&&graphObj?.arcMap instanceof Map){
    if((graphObj.snapshotRevision!=null&&route.graphRevision!==graphObj.snapshotRevision)||!Array.isArray(route.arcIds)||route.arcIds.length!==path.length-1)return null;
    const edge=graphObj?.arcMap?.get(route.arcIds[index]);
    return edge?.from===from&&edge?.to===to?edge:null;
  }
  const edge=graphObj?.edgeMap?.get(from+'-'+to);
  return edge?.from===from&&edge?.to===to?edge:null;
}

/** Preserve the selected arc IDs when slicing path segments for map views. */
export function splitRouteByType(route, graphObj) {
  const path=route?.path;
  if(!Array.isArray(path)||path.length<2)return [];
  const segments=[];
  let current=null;
  for(let i=0;i<path.length-1;i+=1){
    const edge=routeArcAt(route,graphObj,i);
    if(!edge)return [];
    const type=edge.type;
    if(!current||current.type!==type){
      current={type,nodes:[path[i]],arcIds:[],graphRevision:route.graphRevision??null};
      segments.push(current);
    }
    current.nodes.push(path[i+1]);
    current.arcIds.push(edge.arcId);
  }
  return segments;
}
