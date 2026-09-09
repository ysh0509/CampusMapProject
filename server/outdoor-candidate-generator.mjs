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

function addOrMergeCandidate(candidates, input, mergeDistanceM) {
  const existing = candidates.find((candidate) => distanceMetres(candidate.coordinate, input.coordinate) <= mergeDistanceM);
  if (!existing) {
    candidates.push({
      coordinate: input.coordinate,
      signals: new Set(input.signals),
      pathRefs: [input.pathRef],
      turnDegrees: input.turnDegrees || 0
    });
    return;
  }
  input.signals.forEach((signal) => existing.signals.add(signal));
  if (!existing.pathRefs.some((ref) => ref.pathId === input.pathRef.pathId && ref.sourceIndex === input.pathRef.sourceIndex)) {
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

function insertGeometricIntersections(paths) {
  const insertions = paths.map(() => []);
  for (let firstPath = 0; firstPath < paths.length; firstPath += 1) {
    for (let secondPath = firstPath + 1; secondPath < paths.length; secondPath += 1) {
      const first = paths[firstPath].coordinates;
      const second = paths[secondPath].coordinates;
      for (let firstSegment = 0; firstSegment < first.length - 1; firstSegment += 1) {
        for (let secondSegment = 0; secondSegment < second.length - 1; secondSegment += 1) {
          const crossing = segmentIntersection(first[firstSegment], first[firstSegment + 1], second[secondSegment], second[secondSegment + 1]);
          if (!crossing) continue;
          insertions[firstPath].push({ segmentIndex: firstSegment, fraction: crossing.t, coordinate: crossing.coordinate });
          insertions[secondPath].push({ segmentIndex: secondSegment, fraction: crossing.u, coordinate: crossing.coordinate });
        }
      }
    }
  }
  return paths.map((path, pathIndex) => {
    const coordinates = [];
    for (let segmentIndex = 0; segmentIndex < path.coordinates.length - 1; segmentIndex += 1) {
      coordinates.push(path.coordinates[segmentIndex]);
      const segmentInsertions = insertions[pathIndex]
        .filter((entry) => entry.segmentIndex === segmentIndex && entry.fraction > 1e-9 && entry.fraction < 1 - 1e-9)
        .sort((a, b) => a.fraction - b.fraction);
      for (const insertion of segmentInsertions) {
        if (!coordinates.some((coordinate) => distanceMetres(coordinate, insertion.coordinate) < 0.05)) coordinates.push(insertion.coordinate);
      }
    }
    coordinates.push(path.coordinates.at(-1));
    return { ...path, coordinates };
  });
}

const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));

async function insertGeometricIntersectionsAsync(paths, onProgress) {
  const insertions = paths.map(() => []);
  const pairCount = Math.max(1, paths.length * (paths.length - 1) / 2);
  let completedPairs = 0;
  for (let firstPath = 0; firstPath < paths.length; firstPath += 1) {
    for (let secondPath = firstPath + 1; secondPath < paths.length; secondPath += 1) {
      const first = paths[firstPath].coordinates;
      const second = paths[secondPath].coordinates;
      for (let firstSegment = 0; firstSegment < first.length - 1; firstSegment += 1) {
        for (let secondSegment = 0; secondSegment < second.length - 1; secondSegment += 1) {
          const crossing = segmentIntersection(first[firstSegment], first[firstSegment + 1], second[secondSegment], second[secondSegment + 1]);
          if (!crossing) continue;
          insertions[firstPath].push({ segmentIndex: firstSegment, fraction: crossing.t, coordinate: crossing.coordinate });
          insertions[secondPath].push({ segmentIndex: secondSegment, fraction: crossing.u, coordinate: crossing.coordinate });
        }
      }
      completedPairs += 1;
    }
    onProgress?.({
      progress: 5 + Math.round(completedPairs / pairCount * 60),
      stage: 'INTERSECTION_ANALYSIS',
      message: `경로 교차 조합 ${completedPairs.toLocaleString('ko-KR')} / ${pairCount.toLocaleString('ko-KR')} 분석`
    });
    await yieldToEventLoop();
  }
  return paths.map((path, pathIndex) => {
    const coordinates = [];
    for (let segmentIndex = 0; segmentIndex < path.coordinates.length - 1; segmentIndex += 1) {
      coordinates.push(path.coordinates[segmentIndex]);
      const segmentInsertions = insertions[pathIndex]
        .filter((entry) => entry.segmentIndex === segmentIndex && entry.fraction > 1e-9 && entry.fraction < 1 - 1e-9)
        .sort((a, b) => a.fraction - b.fraction);
      for (const insertion of segmentInsertions) {
        if (!coordinates.some((coordinate) => distanceMetres(coordinate, insertion.coordinate) < 0.05)) coordinates.push(insertion.coordinate);
      }
    }
    coordinates.push(path.coordinates.at(-1));
    return { ...path, coordinates };
  });
}

function formatCandidates(candidates, paths, candidateMode) {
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
          sourcePaths: paths
            .filter((path) => candidate.pathRefs.some((ref) => ref.pathId === path.id))
            .map((path) => ({ id: path.id, coordinates: path.coordinates }))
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

  for (const path of paths) {
    path.coordinates.forEach((coordinate, sourceIndex) => {
      const isEndpoint = sourceIndex === 0 || sourceIndex === path.coordinates.length - 1;
      const isIntersection = paths.some((otherPath) => otherPath.id !== path.id
        && otherPath.coordinates.some((otherCoordinate) => distanceMetres(coordinate, otherCoordinate) <= mergeDistanceM));
      const turn = isEndpoint ? 0 : turnDegrees(
        path.coordinates[sourceIndex - 1], coordinate, path.coordinates[sourceIndex + 1]
      );
      if (!isEndpoint && !isIntersection && turn < turnThresholdDeg) return;
      const signals = [];
      if (isIntersection) signals.push('INTERSECTION');
      if (isEndpoint) signals.push('PATH_ENDPOINT');
      else if (turn >= turnThresholdDeg) signals.push('DIRECTION_CHANGE');
      addOrMergeCandidate(candidates, {
        coordinate,
        signals,
        pathRef: { pathId: path.id, sourceIndex },
        turnDegrees: turn
      }, mergeDistanceM);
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

  for (let pathIndex = 0; pathIndex < paths.length; pathIndex += 1) {
    const path = paths[pathIndex];
    path.coordinates.forEach((coordinate, sourceIndex) => {
      const isEndpoint = sourceIndex === 0 || sourceIndex === path.coordinates.length - 1;
      const isIntersection = paths.some((otherPath) => otherPath.id !== path.id
        && otherPath.coordinates.some((otherCoordinate) => distanceMetres(coordinate, otherCoordinate) <= mergeDistanceM));
      const turn = isEndpoint ? 0 : turnDegrees(path.coordinates[sourceIndex - 1], coordinate, path.coordinates[sourceIndex + 1]);
      if (!isEndpoint && !isIntersection && turn < turnThresholdDeg) return;
      const signals = [];
      if (isIntersection) signals.push('INTERSECTION');
      if (isEndpoint) signals.push('PATH_ENDPOINT');
      else if (turn >= turnThresholdDeg) signals.push('DIRECTION_CHANGE');
      addOrMergeCandidate(candidates, {
        coordinate, signals, pathRef: { pathId: path.id, sourceIndex }, turnDegrees: turn
      }, mergeDistanceM);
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
    for (const ref of payload?.pathRefs || []) {
      if (!byPath.has(ref.pathId)) byPath.set(ref.pathId, []);
      byPath.get(ref.pathId).push({
        candidateId: candidate.id,
        promotedNodeId: candidate.promoted_node_id,
        sourceIndex: Number(ref.sourceIndex),
        sourcePath: (payload.sourcePaths || []).find((path) => path.id === ref.pathId)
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
