import assert from 'node:assert/strict';
import test from 'node:test';

import { estimateDistance, findPath, findRoute, findRoutes } from '../../js/campus/pathfinder.js';

function graphFixture() {
  const nodes = [
    { id: 'in_a', type: 'indoor', building_id: 'b1', floor_id: 'f1', coordinate_unit: 'metre', x: 0, y: 0 },
    { id: 'in_b', type: 'indoor', building_id: 'b1', floor_id: 'f1', coordinate_unit: 'metre', x: 1, y: 0 },
    { id: 'in_c', type: 'indoor', building_id: 'b1', floor_id: 'f1', coordinate_unit: 'metre', x: 0, y: 2 },
    { id: 'in_d', type: 'indoor', building_id: 'b1', floor_id: 'f1', coordinate_unit: 'metre', x: 2, y: 0 }
  ];
  const nodeMap = new Map(nodes.map(node => [node.id, node]));
  const graph = new Map([
    ['in_a', [
      { to: 'in_b', edge: { distance: 1, edgeType: 'stairs' } },
      { to: 'in_c', edge: { distance: 2, edgeType: 'walk' } }
    ]],
    ['in_b', [{ to: 'in_d', edge: { distance: 1, edgeType: 'walk' } }]],
    ['in_c', [{ to: 'in_d', edge: { distance: 2, edgeType: 'walk' } }]],
    ['in_d', []]
  ]);
  return { graph, nodeMap };
}

test('prefixed string IDs retain an admissible indoor heuristic', () => {
  const fixture = graphFixture();
  assert.equal(estimateDistance('in_a', 'in_d', fixture.nodeMap), 2);
});

test('legacy findPath contract remains an array', () => {
  assert.deepEqual(findPath(graphFixture(), 'in_a', 'in_d', 'optimal'), ['in_a', 'in_b', 'in_d']);
});

test('stairs avoidance excludes stair and escalator edges', () => {
  const result = findRoute(graphFixture(), 'in_a', 'in_d', 'stairs_avoid');
  assert.equal(result.found, true);
  assert.deepEqual(result.path, ['in_a', 'in_c', 'in_d']);
  assert.equal(result.engineVersion, 'ROUTING_ENGINE_V1');
  assert.equal(result.profile, 'stairs_avoid');
});

test('A* and Dijkstra return the same deterministic route', () => {
  const fixture = graphFixture();
  const astar = findRoute(fixture, 'in_a', 'in_d', 'optimal', { algorithm: 'astar' });
  const dijkstra = findRoute(fixture, 'in_a', 'in_d', 'optimal', { algorithm: 'dijkstra' });
  assert.deepEqual(astar.path, dijkstra.path);
  assert.equal(astar.totalCost, dijkstra.totalCost);
  assert.equal(astar.algorithm, 'astar');
  assert.equal(dijkstra.algorithm, 'dijkstra');
});

test('route profiles can be calculated as one worker batch', () => {
  const results = findRoutes(graphFixture(), 'in_a', 'in_d', ['optimal', 'fastest', 'stairs_avoid']);
  assert.deepEqual(results.map(result => result.profile), ['optimal', 'fastest', 'stairs_avoid']);
  assert.equal(results.every(result => result.found), true);
});

test('different floors do not use image coordinates as a shared metric', () => {
  const nodes = new Map([
    ['f1', { id: 'f1', type: 'indoor', building_id: 'b1', floor_id: 'floor-1', x: 0, y: 0 }],
    ['f2', { id: 'f2', type: 'indoor', building_id: 'b1', floor_id: 'floor-2', x: 0, y: 0 }]
  ]);
  assert.equal(estimateDistance('f1', 'f2', nodes), 0);
});

test('unscaled floor-image coordinates are never treated as metres', () => {
  const nodes = new Map([
    ['a', { id: 'a', type: 'indoor', building_id: 'b1', floor_id: 'floor-1', x: 0, y: 0 }],
    ['b', { id: 'b', type: 'indoor', building_id: 'b1', floor_id: 'floor-1', x: 1000, y: 0 }]
  ]);
  assert.equal(estimateDistance('a', 'b', nodes), 0);
});
