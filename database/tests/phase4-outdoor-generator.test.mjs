import assert from 'node:assert/strict';
import test from 'node:test';

import { buildEdgeSegments, generateNodeCandidates, validateOutdoorPaths } from '../../server/outdoor-candidate-generator.mjs';

const paths = [
  { id: 'MAIN', coordinates: [[126.998, 37.558], [126.9982, 37.5582], [126.9985, 37.5582]] },
  { id: 'CROSS', coordinates: [[126.9982, 37.5582], [126.9982, 37.5585]] }
];

test('Phase 4 generator emits review-only endpoint, turn, and intersection candidates', () => {
  const candidates = generateNodeCandidates(paths);
  assert.ok(candidates.length >= 4);
  assert.ok(candidates.every((candidate) => candidate.payload.scope === 'OUTDOOR'));
  assert.ok(candidates.some((candidate) => candidate.featureSet.signals.includes('INTERSECTION')));
  assert.ok(candidates.some((candidate) => candidate.featureSet.signals.includes('DIRECTION_CHANGE')));
  assert.ok(candidates.every((candidate) => candidate.score > 0 && candidate.score <= 1));
});

test('geometric crossings become intersection-only candidates without a shared source vertex', () => {
  const candidates = generateNodeCandidates([
    { id: 'HORIZONTAL', coordinates: [[126.997, 37.558], [126.999, 37.558]] },
    { id: 'VERTICAL', coordinates: [[126.998, 37.557], [126.998, 37.559]] }
  ], { candidateMode: 'INTERSECTIONS_ONLY', mergeDistanceM: 2 });
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].featureSet.signals, ['INTERSECTION']);
  assert.ok(Math.abs(candidates[0].coordinate[0] - 126.998) < 1e-9);
  assert.ok(Math.abs(candidates[0].coordinate[1] - 37.558) < 1e-9);
  assert.equal(candidates[0].payload.pathRefs.length, 2);
});

test('edge candidates are built only between promoted nodes and preserve curved source points', () => {
  const generated = generateNodeCandidates([{ id: 'CURVE', coordinates: paths[0].coordinates }], { turnThresholdDeg: 10 });
  const reviewed = generated.map((candidate, index) => ({
    id: `candidate-${index}`,
    promoted_node_id: `node-${index}`,
    original_payload: candidate.payload
  }));
  const segments = buildEdgeSegments(reviewed);
  assert.equal(segments.length, reviewed.length - 1);
  assert.ok(segments.every((segment) => segment.coordinates.length >= 2));
  assert.ok(segments.every((segment) => segment.distanceM > 0));
});

test('invalid or remote coordinates are rejected before database access', () => {
  assert.throws(() => generateNodeCandidates([{ id: 'BAD', coordinates: [[0, 0], [1, 1]] }]), /범위를 벗어난/);
});

test('path validation accepts more than the former 400-path hard limit', () => {
  const manyPaths = Array.from({ length: 450 }, (_, index) => ({
    id: `PATH-${index}`,
    coordinates: [[126.998, 37.558], [126.99801, 37.55801]]
  }));
  assert.equal(validateOutdoorPaths(manyPaths).length, 450);
});
