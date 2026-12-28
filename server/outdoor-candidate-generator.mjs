const EARTH_RADIUS_M = 6371008.8;

export const PHASE4_GENERATORS = Object.freeze({
  node: Object.freeze({
    id: '21000000-0000-0000-0000-000000000001',
    key: 'OUTDOOR_NODE_GENERATOR',
    version: 'OUTDOOR_NODE_GENERATOR_V1'
  }),
  edge: Object.freeze({
    id: '21000000-0000-0000-0000-000000000002',
    key: 'OUTDOOR_EDGE_GENERATOR',
    version: 'OUTDOOR_EDGE_GENERATOR_V1'
  })
});

function radians(value) {
  return value * Math.PI / 180;
}

export function distanceMetres(a, b) {
  const lat1 = radians(a[1]);
  const lat2 = radians(b[1]);
  const deltaLat = lat2 - lat1;
  const deltaLng = radians(b[0] - a[0]);
  const h = Math.sin(deltaLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2;
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function turnDegrees(previous, current, next) {
  const metresPerLng = 111320 * Math.cos(radians(current[1]));
  const inVector = [
    (current[0] - previous[0]) * metresPerLng,
    (current[1] - previous[1]) * 110540
  ];
  const outVector = [
    (next[0] - current[0]) * metresPerLng,
    (next[1] - current[1]) * 110540
  ];
  const inLength = Math.hypot(...inVector);
  const outLength = Math.hypot(...outVector);
  if (inLength === 0 || outLength === 0) return 0;
  const cosine = Math.max(-1, Math.min(1,
    (inVector[0] * outVector[0] + inVector[1] * outVector[1]) / (inLength * outLength)
  ));
  return Math.acos(cosine) * 180 / Math.PI;
}

export function validateOutdoorPaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error('보행로는 1개 이상 입력해야 합니다.');
  }
  let totalCoordinateCount = 0;
  const validated = paths.map((path, pathIndex) => {
    const id = String(path?.id || `PATH-${pathIndex + 1}`).slice(0, 80);
    if (!Array.isArray(path?.coordinates) || path.coordinates.length < 2 || path.coordinates.length > 500) {
      throw new Error(`${id}: 좌표는 2개 이상 500개 이하여야 합니다.`);
    }
    totalCoordinateCount += path.coordinates.length;
    const coordinates = path.coordinates.map((coordinate) => {
      if (!Array.isArray(coordinate) || coordinate.length < 2) throw new Error(`${id}: 잘못된 좌표입니다.`);
      const lng = Number(coordinate[0]);
      const lat = Number(coordinate[1]);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)
          || lng < 126.8 || lng > 127.2 || lat < 37.4 || lat > 37.75) {
        throw new Error(`${id}: 서울 캠퍼스 검증 범위를 벗어난 좌표입니다.`);
      }
      return [lng, lat];
    });
    return { id, coordinates };
  });
  if (totalCoordinateCount > 100000) {
    throw new Error('전체 경로 좌표는 한 작업에서 100,000개를 초과할 수 없습니다. 범위를 나누어 실행하십시오.');
  }
  return validated;
}

// At 37.4–37.75° latitude a longitude degree is longer than 87 km.
// 1/80,000 degrees per metre safely bounds both axes for the accepted
// coordinate envelope (including the tiny intersection tolerance).
// The grid is only a broad-phase filter; all proximity decisions still use
// the original great-circle calculation and original insertion order.
class NearbyPoints {
  constructor(radius) {
    this.radius = radius;
    this.cell = Number.isFinite(radius) && radius > 0 ? radius / 80000 : null;
    // Very small cells may yield unsafe integer indices; retain exact scan.
    if (this.cell < 1e-12) this.cell = null;
    this.items = [];
    // Integer x -> integer y -> chronological bucket. Avoid building nine
    // string keys and generator objects on every geometric proximity query.
    this.grid = new Map();
    this.nextOrder = 0;
  }

  add(coordinate, value) {
    const item = { coordinate, value, order: this.nextOrder++ };
    if (!this.cell) {
      this.items.push(item);
      return;
    }
    const x = Math.floor(coordinate[0] / this.cell);
    const y = Math.floor(coordinate[1] / this.cell);
    let column = this.grid.get(x);
    if (!column) this.grid.set(x, column = new Map());
    let bucket = column.get(y);
    if (!bucket) column.set(y, bucket = []);
    bucket.push(item);
  }

  matches(items, coordinate, excludedValue, strict) {
    if (!items) return false;
    for (const item of items) {
      // Values are either a string path ID or the null seen-point marker.
      if (item.value === excludedValue) continue;
      const distance = distanceMetres(item.coordinate, coordinate);
      if (strict ? distance < this.radius : distance <= this.radius) return true;
    }
    return false;
  }

  any(coordinate, excludedValue, strict = false) {
    if (!this.cell) return this.matches(this.items, coordinate, excludedValue, strict);
    const x = Math.floor(coordinate[0] / this.cell);
    const y = Math.floor(coordinate[1] / this.cell);
    for (let dx = -1; dx <= 1; dx += 1) {
      const column = this.grid.get(x + dx);
      if (!column) continue;
      for (let dy = -1; dy <= 1; dy += 1) {
        if (this.matches(column.get(y + dy), coordinate, excludedValue, strict)) return true;
      }
    }
    return false;
  }

  firstInBucket(items, coordinate, match) {
    if (!items) return match;
    for (const item of items) {
      // Each bucket is chronological: once we reach a later item, all
      // remaining items cannot win. The original global order is retained.
      if (match && item.order >= match.order) break;
      if (distanceMetres(item.coordinate, coordinate) <= this.radius) return item;
    }
    return match;
  }

  first(coordinate) {
    if (!this.cell) return this.firstInBucket(this.items, coordinate, null)?.value;
    const x = Math.floor(coordinate[0] / this.cell);
    const y = Math.floor(coordinate[1] / this.cell);
    let match = null;
    for (let dx = -1; dx <= 1; dx += 1) {
      const column = this.grid.get(x + dx);
      if (!column) continue;
      for (let dy = -1; dy <= 1; dy += 1) {
        match = this.firstInBucket(column.get(y + dy), coordinate, match);
      }
    }
    // The first matching candidate in input order, not the nearest candidate.
    return match?.value;
  }
}

function addOrMergeCandidate(candidates, candidateIndex, input) {
  const existing = candidateIndex.first(input.coordinate);
  if (!existing) {
    const candidate = {
      coordinate: input.coordinate,
      signals: new Set(input.signals),
      pathRefs: [input.pathRef],
      refIndices: new Map([[input.pathRef.pathId, new Set([input.pathRef.sourceIndex])]]),
      turnDegrees: input.turnDegrees || 0
    };
    candidates.push(candidate);
    candidateIndex.add(input.coordinate, candidate);
    return;
  }
  input.signals.forEach((signal) => existing.signals.add(signal));
  const { pathId, sourceIndex } = input.pathRef;
  if (!existing.refIndices.has(pathId)) existing.refIndices.set(pathId, new Set());
  const seenIndices = existing.refIndices.get(pathId);
  if (!seenIndices.has(sourceIndex)) {
    seenIndices.add(sourceIndex);
    existing.pathRefs.push(input.pathRef);
  }
  existing.turnDegrees = Math.max(existing.turnDegrees, input.turnDegrees || 0);
  if (existing.pathRefs.length > 1) existing.signals.add('INTERSECTION');
}

function segmentIntersection(a, b, c, d) {
  const denominator = (d[1] - c[1]) * (b[0] - a[0]) - (d[0] - c[0]) * (b[1] - a[1]);
  if (Math.abs(denominator) < 1e-12) return null;
  const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / denominator;
  const u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / denominator;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return { coordinate: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], t, u };
}

// The packed bounding-box tree avoids all-pairs segment tests on sparse
// campus collections. Bounds include the original intersection tolerance,
// so it never substitutes approximate geometry for segmentIntersection.
function segmentBounds(a, b, pathIndex, segmentIndex) {
  const segmentSpan = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
  // The exact classifier accepts |denominator| >= 1e-12. Near that
  // floor, cancellation magnifies IEEE-754 error in t/u. A deliberately
  // conservative relative pad covers both numerical and endpoint tolerance,
  // and is much smaller for normal short walkable segments.
  const pad = segmentSpan * 0.001 + 1e-12;
  return {
    a, b, pathIndex, segmentIndex,
    minX: Math.min(a[0], b[0]) - pad, maxX: Math.max(a[0], b[0]) + pad,
    minY: Math.min(a[1], b[1]) - pad, maxY: Math.max(a[1], b[1]) + pad
  };
}

function overlap(a, b) {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

function buildSegmentTree(entries) {
  if (!entries.length) return null;
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const item of entries) {
    bounds.minX = Math.min(bounds.minX, item.minX);
    bounds.maxX = Math.max(bounds.maxX, item.maxX);
    bounds.minY = Math.min(bounds.minY, item.minY);
    bounds.maxY = Math.max(bounds.maxY, item.maxY);
  }
  if (entries.length <= 16) return { ...bounds, entries };
  const xAxis = bounds.maxX - bounds.minX >= bounds.maxY - bounds.minY;
  entries.sort(xAxis
    ? (a, b) => a.minX + a.maxX - b.minX - b.maxX
    : (a, b) => a.minY + a.maxY - b.minY - b.maxY);
  const mid = Math.floor(entries.length / 2);
  return {
    ...bounds,
    left: buildSegmentTree(entries.slice(0, mid)),
    right: buildSegmentTree(entries.slice(mid))
  };
}

function querySegments(tree, query, visit) {
  if (!tree || !overlap(tree, query)) return;
  if (tree.entries) {
    for (const item of tree.entries) {
      if (item.pathIndex > query.pathIndex && overlap(item, query)) visit(item);
    }
    return;
  }
  querySegments(tree.left, query, visit);
  querySegments(tree.right, query, visit);
}

function prepareIntersections(paths) {
  const segments = paths.map((path, pathIndex) => path.coordinates.slice(1).map((b, segmentIndex) =>
    segmentBounds(path.coordinates[segmentIndex], b, pathIndex, segmentIndex)));
  return {
    segments,
    tree: buildSegmentTree(segments.flat()),
    insertions: segments.map(path => path.map(() => []))
  };
}

function collectFirstPathCrossings(state, firstPath) {
  // Restore the old deterministic order: second path, first segment, second
  // segment. Stable equal-fraction insertion order remains unchanged.
  const crossings = [];
  for (const first of state.segments[firstPath]) {
    querySegments(state.tree, first, (second) => {
      const crossing = segmentIntersection(first.a, first.b, second.a, second.b);
      if (crossing) crossings.push({ first, second, crossing });
    });
  }
  crossings.sort((a, b) =>
    a.second.pathIndex - b.second.pathIndex
    || a.first.segmentIndex - b.first.segmentIndex
    || a.second.segmentIndex - b.second.segmentIndex);
  for (const { first, second, crossing } of crossings) {
    state.insertions[first.pathIndex][first.segmentIndex].push({ fraction: crossing.t, coordinate: crossing.coordinate });
    state.insertions[second.pathIndex][second.segmentIndex].push({ fraction: crossing.u, coordinate: crossing.coordinate });
  }
}

function expandIntersections(paths, insertions) {
  if (paths.length !== insertions.length) throw new Error('교차 경로 정합 오류');
  return paths.map((path, pathIndex) => {
    const coordinates = [];
    const seen = new NearbyPoints(0.05);
    for (let segmentIndex = 0; segmentIndex < path.coordinates.length - 1; segmentIndex += 1) {
      coordinates.push(path.coordinates[segmentIndex]);
      seen.add(path.coordinates[segmentIndex], null);
      const segmentInsertions = insertions[pathIndex][segmentIndex]
        .filter((entry) => entry.fraction > 1e-9 && entry.fraction < 1 - 1e-9)
        .sort((a, b) => a.fraction - b.fraction);
      for (const insertion of segmentInsertions) {
        if (!seen.any(insertion.coordinate, undefined, true)) {
          coordinates.push(insertion.coordinate);
          seen.add(insertion.coordinate, null);
        }
      }
    }
    coordinates.push(path.coordinates.at(-1));
    return { ...path, coordinates };
  });
}

function insertGeometricIntersections(paths) {
  const state = prepareIntersections(paths);
  for (let firstPath = 0; firstPath < paths.length; firstPath += 1) {
    collectFirstPathCrossings(state, firstPath);
  }
  return expandIntersections(paths, state.insertions);
}

const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));

async function insertGeometricIntersectionsAsync(paths, onProgress) {
  const state = prepareIntersections(paths);
  const pairCount = Math.max(1, paths.length * (paths.length - 1) / 2);
  let completedPairs = 0;
  for (let firstPath = 0; firstPath < paths.length; firstPath += 1) {
    collectFirstPathCrossings(state, firstPath);
    completedPairs += paths.length - 1 - firstPath;
    onProgress?.({
      progress: 5 + Math.round(completedPairs / pairCount * 60),
      stage: 'INTERSECTION_ANALYSIS',
      message: `경로 교차 조합 ${completedPairs.toLocaleString('ko-KR')} / ${pairCount.toLocaleString('ko-KR')} 분석`
    });
    await yieldToEventLoop();
  }
  return expandIntersections(paths, state.insertions);
}

function createCandidateIndexes(paths, mergeDistanceM) {
  const allPoints = new NearbyPoints(mergeDistanceM);
  for (const path of paths) {
    for (const coordinate of path.coordinates) allPoints.add(coordinate, path.id);
  }
  return { allPoints, candidateIndex: new NearbyPoints(mergeDistanceM) };
}

function formatCandidates(candidates, paths, candidateMode) {
  const pathIndices = new Map();
  for (let index = 0; index < paths.length; index += 1) {
    const id = paths[index].id;
    if (!pathIndices.has(id)) pathIndices.set(id, []);
    pathIndices.get(id).push(index);
  }
  return candidates
    .filter((candidate) => candidateMode !== 'INTERSECTIONS_ONLY' || candidate.signals.has('INTERSECTION'))
    .map((candidate, index) => {
      const signals = [...candidate.signals].sort();
      const score = signals.includes('INTERSECTION')
        ? 0.95
        : (signals.includes('PATH_ENDPOINT') ? 0.78 : Math.min(0.88, 0.62 + candidate.turnDegrees / 300));
      return {
        key: `OUT-NODE-${String(index + 1).padStart(3, '0')}`,
        coordinate: candidate.coordinate,
        score: Number(score.toFixed(3)),
        featureSet: {
          scope: 'OUTDOOR',
          signals,
          turn_degrees: Number(candidate.turnDegrees.toFixed(2)),
          source_path_count: candidate.pathRefs.length
        },
        payload: {
          scope: 'OUTDOOR',
          kind: signals.includes('INTERSECTION') ? 'INTERSECTION' : (signals.includes('DIRECTION_CHANGE') ? 'TURN' : 'WAYPOINT'),
          coordinate: candidate.coordinate,
          pathRefs: candidate.pathRefs,
          sourcePaths: [...new Set(candidate.pathRefs.map(ref => ref.pathId))]
            .flatMap(id => pathIndices.get(id) || [])
            .sort((a, b) => a - b)
            .map(index => ({ id: paths[index].id, coordinates: paths[index].coordinates }))
        }
      };
    });
}

export function generateNodeCandidates(rawPaths, options = {}) {
  const paths = insertGeometricIntersections(validateOutdoorPaths(rawPaths));
  const turnThresholdDeg = Number(options.turnThresholdDeg ?? 24);
  const mergeDistanceM = Number(options.mergeDistanceM ?? 6);
  const candidateMode = String(options.candidateMode || 'ALL').toUpperCase();
  const candidates = [];
  const { allPoints, candidateIndex } = createCandidateIndexes(paths, mergeDistanceM);

  for (const path of paths) {
    path.coordinates.forEach((coordinate, sourceIndex) => {
      const isEndpoint = sourceIndex === 0 || sourceIndex === path.coordinates.length - 1;
      const isIntersection = allPoints.any(coordinate, path.id);
      const turn = isEndpoint ? 0 : turnDegrees(
        path.coordinates[sourceIndex - 1], coordinate, path.coordinates[sourceIndex + 1]
      );
      if (!isEndpoint && !isIntersection && turn < turnThresholdDeg) return;
      const signals = [];
      if (isIntersection) signals.push('INTERSECTION');
      if (isEndpoint) signals.push('PATH_ENDPOINT');
      else if (turn >= turnThresholdDeg) signals.push('DIRECTION_CHANGE');
      addOrMergeCandidate(candidates, candidateIndex, {
        coordinate,
        signals,
        pathRef: { pathId: path.id, sourceIndex },
        turnDegrees: turn
      });
    });
  }

  return formatCandidates(candidates, paths, candidateMode);
}

export async function generateNodeCandidatesAsync(rawPaths, options = {}, onProgress) {
  const validatedPaths = validateOutdoorPaths(rawPaths);
  onProgress?.({ progress: 3, stage: 'VALIDATING', message: `${validatedPaths.length.toLocaleString('ko-KR')}개 경로 입력 검증 완료` });
  const paths = await insertGeometricIntersectionsAsync(validatedPaths, onProgress);
  const turnThresholdDeg = Number(options.turnThresholdDeg ?? 24);
  const mergeDistanceM = Number(options.mergeDistanceM ?? 6);
  const candidateMode = String(options.candidateMode || 'ALL').toUpperCase();
  const candidates = [];
  const { allPoints, candidateIndex } = createCandidateIndexes(paths, mergeDistanceM);

  for (let pathIndex = 0; pathIndex < paths.length; pathIndex += 1) {
    const path = paths[pathIndex];
    path.coordinates.forEach((coordinate, sourceIndex) => {
      const isEndpoint = sourceIndex === 0 || sourceIndex === path.coordinates.length - 1;
      const isIntersection = allPoints.any(coordinate, path.id);
      const turn = isEndpoint ? 0 : turnDegrees(path.coordinates[sourceIndex - 1], coordinate, path.coordinates[sourceIndex + 1]);
      if (!isEndpoint && !isIntersection && turn < turnThresholdDeg) return;
      const signals = [];
      if (isIntersection) signals.push('INTERSECTION');
      if (isEndpoint) signals.push('PATH_ENDPOINT');
      else if (turn >= turnThresholdDeg) signals.push('DIRECTION_CHANGE');
      addOrMergeCandidate(candidates, candidateIndex, {
        coordinate, signals, pathRef: { pathId: path.id, sourceIndex }, turnDegrees: turn
      });
    });
    onProgress?.({
      progress: 65 + Math.round((pathIndex + 1) / paths.length * 25),
      stage: 'CANDIDATE_BUILDING',
      message: `후보 판정 경로 ${pathIndex + 1} / ${paths.length}`
    });
    await yieldToEventLoop();
  }
  return formatCandidates(candidates, paths, candidateMode);
}

export function buildEdgeSegments(nodeCandidates) {
  const byPath = new Map();
  for (const candidate of nodeCandidates) {
    const payload = candidate.final_payload || candidate.original_payload;
    const sourcePaths = new Map();
    for (const path of payload?.sourcePaths || []) {
      if (!sourcePaths.has(path.id)) sourcePaths.set(path.id, path);
    }
    for (const ref of payload?.pathRefs || []) {
      if (!byPath.has(ref.pathId)) byPath.set(ref.pathId, []);
      byPath.get(ref.pathId).push({
        candidateId: candidate.id,
        promotedNodeId: candidate.promoted_node_id,
        sourceIndex: Number(ref.sourceIndex),
        sourcePath: sourcePaths.get(ref.pathId)
      });
    }
  }

  const segments = [];
  for (const [pathId, nodes] of byPath) {
    const approved = nodes
      .filter((node) => node.promotedNodeId && node.sourcePath)
      .sort((a, b) => a.sourceIndex - b.sourceIndex);
    for (let index = 1; index < approved.length; index += 1) {
      const from = approved[index - 1];
      const to = approved[index];
      if (from.promotedNodeId === to.promotedNodeId || from.sourceIndex === to.sourceIndex) continue;
      const coordinates = from.sourcePath.coordinates.slice(from.sourceIndex, to.sourceIndex + 1);
      segments.push({
        pathId,
        fromCandidateId: from.candidateId,
        toCandidateId: to.candidateId,
        fromNodeId: from.promotedNodeId,
        toNodeId: to.promotedNodeId,
        coordinates,
        distanceM: coordinates.slice(1).reduce((sum, coordinate, coordinateIndex) =>
          sum + distanceMetres(coordinates[coordinateIndex], coordinate), 0)
      });
    }
  }
  return segments;
}
