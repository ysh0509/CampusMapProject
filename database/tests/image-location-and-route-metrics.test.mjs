import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyImageLocation } from '../../js/campus/image_location_classifier.js';
import { calculateMovementMetrics, calculateRouteEdgeCost } from '../../js/campus/route_metrics.js';

const campus = {
  code: 'DGU-SEOUL',
  boundary: { type: 'Polygon', coordinates: [[[126.99, 37.55], [127.01, 37.55], [127.01, 37.57], [126.99, 37.57], [126.99, 37.55]]] }
};
const serviceAreas = [{
  code: 'SEOUL-JUNGGU-PIL', name: '필동', administrativeLevel: 'ADMINISTRATIVE_DONG',
  boundary: { type: 'Polygon', coordinates: [[[126.97, 37.53], [127.03, 37.53], [127.03, 37.59], [126.97, 37.59], [126.97, 37.53]]] }
}];

test('trusted geotag decides campus inclusion before visual evidence', () => {
  const output = classifyImageLocation({ campus, serviceAreas, geotag: { lat: 37.56, lng: 127 } });
  assert.equal(output.state, 'ON_CAMPUS');
  assert.equal(output.source, 'EXIF_GPS');
});

test('outside-campus geotag resolves an administrative area', () => {
  const output = classifyImageLocation({ campus, serviceAreas, geotag: { lat: 37.58, lng: 127.02 } });
  assert.equal(output.state, 'OFF_CAMPUS');
  assert.equal(output.administrativeArea.name, '필동');
});

test('weak visual evidence is reviewable rather than falsely geocoded', () => {
  const output = classifyImageLocation({
    campus,
    vision: { landmarks: [{ campusCode: campus.code, label: '명진관', confidence: 0.6 }] }
  });
  assert.equal(output.state, 'REVIEW_REQUIRED');
  assert.equal(output.administrativeArea, undefined);
});

test('movement distance combines horizontal distance and elevation difference', () => {
  const metrics = calculateMovementMetrics({ distance: 12, elevation_diff: 5 });
  assert.equal(metrics.movementDistanceM, 13);
  assert.equal(metrics.grade, 5 / 12);
});

test('uphill direction costs more than reverse direction for low effort routing', () => {
  const uphill = calculateRouteEdgeCost({ distance: 100, elevation_diff: 10 }, 'low_effort');
  const downhill = calculateRouteEdgeCost({ distance: 100, elevation_diff: -10 }, 'low_effort');
  assert.ok(uphill.cost > downhill.cost);
  assert.equal(uphill.movementDistanceM, downhill.movementDistanceM);
});

test('accessible profile blocks stairs explicitly', () => {
  const result = calculateRouteEdgeCost({ distance: 10, edgeType: 'stairs' }, 'accessible');
  assert.equal(result.cost, Infinity);
  assert.equal(result.blockedReason, 'ACCESSIBILITY_RESTRICTION');
});

