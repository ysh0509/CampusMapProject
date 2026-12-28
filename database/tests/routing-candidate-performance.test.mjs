import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { findRoutes } from '../../js/campus/pathfinder.js';
import { generateNodeCandidates, generateNodeCandidatesAsync, buildEdgeSegments } from '../../server/outdoor-candidate-generator.mjs';

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function candidateFixture() {
  return [
    { id: 'A', coordinates: [[126.9979,37.558], [126.998,37.558], [126.9982,37.558], [126.9981,37.558]] },
    { id: 'B', coordinates: [[126.998,37.5579], [126.998,37.5582]] },
    { id: 'C', coordinates: [[126.99803,37.5579], [126.99803,37.5582]] },
    { id: 'A', coordinates: [[126.998,37.5579], [126.998001,37.55800000001]] },
    { id: 'D', coordinates: [[126.9981,37.558], [126.9981,37.558], [126.9981,37.5581], [126.9979,37.5582]] }
  ];
}

// Immutable pre-optimization result digests from main bfb5c78344a468.
// Includes duplicate path IDs, repeated source points, an interior crossing,
// crossings at endpoints, competing merged candidates and both candidate modes.
const candidateCases = [
  [{"mergeDistanceM":0,"candidateMode":"ALL","turnThresholdDeg":24},"ac6920ec660b5fcada08b5b6f32c2943d4e510fe3560117eb3b10e20a17792c6","c8d1aa43a54c374c6de7f960b3a13fb65253cff6959556b797b8c2a904b665b4"],
  [{"mergeDistanceM":0,"candidateMode":"INTERSECTIONS_ONLY","turnThresholdDeg":24},"139a0953a0c5a109977123c0e79b64841f04e283950c0a86c80eccef71ac51b4","14aaa53a5dab43a4d6328e59c7515398850a540aa906f66a71149add58a191dd"],
  [{"mergeDistanceM":0.05,"candidateMode":"ALL","turnThresholdDeg":24},"ac6920ec660b5fcada08b5b6f32c2943d4e510fe3560117eb3b10e20a17792c6","c8d1aa43a54c374c6de7f960b3a13fb65253cff6959556b797b8c2a904b665b4"],
  [{"mergeDistanceM":0.05,"candidateMode":"INTERSECTIONS_ONLY","turnThresholdDeg":24},"139a0953a0c5a109977123c0e79b64841f04e283950c0a86c80eccef71ac51b4","14aaa53a5dab43a4d6328e59c7515398850a540aa906f66a71149add58a191dd"],
  [{"mergeDistanceM":2,"candidateMode":"ALL","turnThresholdDeg":24},"f362527f4e0b89c5d3df41e18528964e2da71af81a2de3e9e578891e2a9ed89b","91991926d20b65f351519eeb06f1e9b423567eefaba9982d2450fa4d659a81d0"],
  [{"mergeDistanceM":2,"candidateMode":"INTERSECTIONS_ONLY","turnThresholdDeg":24},"368b1a979a7b93331e83d4301b6b148115456f59bcbb3fba91366fe97559f2e0","b5e9491df8487fdbb16a942af49e89fa4519cf392a4498e4e18a3d40af02e102"],
  [{"mergeDistanceM":6,"candidateMode":"ALL","turnThresholdDeg":24},"f37e30b4d85fae5e4547da785deb0a8f8a86f31de81fd16aea1c357ee15701a8","e67b37d759ab6f1f87a4247d702de82cd9d2cc678dfe63f7e3ecf608f5938b89"],
  [{"mergeDistanceM":6,"candidateMode":"INTERSECTIONS_ONLY","turnThresholdDeg":24},"0561b330b01bebcd86d7470a2faf3c981b51edba4a73ebccc46bdad1d86d62c6","e1df8461a4c6a7728624f0b120bbb6d489769a03132c1bed5cb8862e166f30ec"],
  [{"mergeDistanceM":23,"candidateMode":"ALL","turnThresholdDeg":24},"58df32caf726d99e2eedd6b9bbd8e05ec70fc1b98c87e3a813846640353bf62e","26d07d4b08e2a2dbd728bf19d31e2b95e6b5c5488d973adcf6eff9ec08f0dd93"],
  [{"mergeDistanceM":23,"candidateMode":"INTERSECTIONS_ONLY","turnThresholdDeg":24},"58df32caf726d99e2eedd6b9bbd8e05ec70fc1b98c87e3a813846640353bf62e","26d07d4b08e2a2dbd728bf19d31e2b95e6b5c5488d973adcf6eff9ec08f0dd93"],
  [{"mergeDistanceM":1000,"candidateMode":"ALL","turnThresholdDeg":24},"089142ea2fb278f497b4d49a354789aefe88268d87d2e266a3bb446eb2dd8df5","4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945"],
  [{"mergeDistanceM":1000,"candidateMode":"INTERSECTIONS_ONLY","turnThresholdDeg":24},"089142ea2fb278f497b4d49a354789aefe88268d87d2e266a3bb446eb2dd8df5","4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945"],
];

for (const [options, expected, edgeExpected] of candidateCases) {
  test(`candidate/edge exact baseline and async parity ${JSON.stringify(options)}`, async () => {
    const input = candidateFixture();
    const sync = generateNodeCandidates(input, options);
    assert.equal(digest(sync), expected);
    const progress = [];
    assert.deepEqual(await generateNodeCandidatesAsync(input, options, update => progress.push(update)), sync);
    assert.equal(progress[0].stage, 'VALIDATING');
    assert.equal(progress.at(-1).progress, 90);
    assert.ok(progress.every((v, i) => i === 0 || v.progress >= progress[i-1].progress));
    const reviewed = sync.map((candidate, index) => ({
      id: `candidate-${index}`,
      promoted_node_id: index % 4 === 3 ? null : `node-${index}`,
      original_payload: candidate.payload
    }));
    assert.equal(digest(buildEdgeSegments(reviewed)), edgeExpected);
  });
}

test('batch uses fresh graph and goal on separate requests, including new transit edge', () => {
  const graph = new Map();
  const nodeMap = new Map();
  for (let i=0; i<4; i++) {
    nodeMap.set(i, {type:'indoor',building_id:'b',floor_id:'f',coordinate_unit:'metre',x:i*1000,y:0});
    graph.set(i, i<3 ? [{to:i+1,edge:{distance:1000,edgeType:'walk'}}] : []);
  }
  const fixture = { graph,nodeMap };
  const modes = ['optimal','fastest','stairs_avoid'];
  const previous = findRoutes(fixture,0,3,modes);
  assert.ok(previous.every(result=>result.path.length===4));
  graph.get(0).push({to:3,edge:{distance:50000,edgeType:'subway'}});
  const current = findRoutes(fixture,0,3,modes);
  assert.deepEqual(current[0].path,[0,1,2,3]);
  assert.deepEqual(current[1].path,[0,3]);
  assert.deepEqual(current[2].path,[0,3]);
  assert.deepEqual(findRoutes(fixture,0,3,modes,{algorithm:'dijkstra'})
    .map(result=>result.path),current.map(result=>result.path));
  assert.ok(findRoutes(fixture,0,2,modes).every(result=>result.path.at(-1)===2));
});
