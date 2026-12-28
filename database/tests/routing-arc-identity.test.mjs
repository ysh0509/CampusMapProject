import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRoutingGraph, makeRoutingWorkerGraph } from '../../js/campus/graph_manager.js';
import { findRoute, findPath } from '../../js/campus/pathfinder.js';
import { routeArcAt, splitRouteByType } from '../../js/campus/route_metrics.js';
import { drawPath } from '../../js/campus/renderer.js';

const id = n => `00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const [S,W,T,F] = [id(1),id(2),id(3),id(4)];
const node=(id,longitude)=>({id,name:id,lat:37.55,lng:126.998+longitude});
function fixture(){
  return {
    outdoor_nodes:[node('a',0),node('b',0.000001),node('c',0.000002)],
    outdoor_edges:[
      {id:S,from_node:'a',to_node:'b',distance:10,type:'stairs',direction:'bidirectional',elevation_diff:1,path_points:[[37.55,126.998],[37.550002,126.9980005],[37.55,126.998001]]},
      {id:W,from_node:'a',to_node:'b',distance:120,type:'walk',direction:'bidirectional',elevation_diff:0,path_points:[[37.55,126.998],[37.549998,126.9980005],[37.55,126.998001]]},
      {id:F,from_node:'b',to_node:'c',distance:3,type:'walk',direction:'forward',path_points:[[37.55,126.998001],[37.55,126.998002]]}
    ],
    indoor_nodes:[{id:'room',building_id:'B',floor_id:'F',x:100,y:100}],
    indoor_edges:[],
    transfer_edges:[{id:T,from_node:'room',to_node:'a',outdoor_node_id:'a',indoor_node_id:'room',cost:5,type:'transfer',direction:'bidirectional',elevation_diff:-1}]
  };
}
function graph(f=fixture(),snapshotRevision='"test-etag"'){return buildRoutingGraph(f,{snapshotRevision});}

test('parallel edges retain UUID + direction and never resolve by ambiguous pair',()=>{
  const g=graph();
  assert.equal(g.arcMap.size,7);
  assert.equal(g.edgeMap.has('out_a-out_b'),false);
  assert.deepEqual(g.parallelArcs.get('out_a-out_b'),[S+':F',W+':F']);
  const best=findRoute(g,'out_a','out_b','optimal');
  const accessible=findRoute(g,'out_a','out_b','stairs_avoid');
  assert.deepEqual(best.path,accessible.path);
  assert.deepEqual(best.arcIds,[S+':F']);
  assert.deepEqual(accessible.arcIds,[W+':F']);
  assert.equal(best.distanceM,10);assert.equal(accessible.distanceM,120);
  assert.equal(best.totalCost,26);
  assert.equal(accessible.totalCost,accessible.estimatedSeconds);
  assert.equal(routeArcAt(best,g,0).edgeId,S);
  assert.equal(routeArcAt(accessible,g,0).edgeId,W);
  assert.equal(routeArcAt(best.path,g,0),null);
  assert.deepEqual(findPath(g,'out_a','out_b'),best.path);
});
test('physical direction and reverse geometry/elevation retained, no reverse arc for one-way',()=>{
  const g=graph();
  assert.deepEqual(findRoute(g,'out_b','out_a').arcIds,[S+':R']);
  assert.equal(g.arcMap.get(S+':R').elevation_diff,-1);
  assert.deepEqual(g.arcMap.get(S+':R').path_points,g.arcMap.get(S+':F').path_points.slice().reverse());
  assert.equal(g.arcMap.has(F+':R'),false);
  assert.equal(findRoute(g,'out_c','out_b').found,false);
  assert.equal(routeArcAt(['out_c','out_b'],g,0),null);
  assert.deepEqual(findRoute(g,'in_room','out_a').arcIds,[T+':F']);
  assert.deepEqual(findRoute(g,'out_a','in_room').arcIds,[T+':R']);
  assert.equal(g.arcMap.get(T+':R').elevation_diff,1);
});

test('equal-cost parallel choice is deterministic across shuffled source rows',()=>{
  const f=fixture();
  f.outdoor_edges[1].distance=10;f.outdoor_edges[1].type='stairs';f.outdoor_edges[1].elevation_diff=1;
  assert.deepEqual(findRoute(graph(f),'out_a','out_b').arcIds,[S+':F']);
  f.outdoor_edges.reverse();
  assert.deepEqual(findRoute(graph(f),'out_a','out_b').arcIds,[S+':F']);
});
test('route segment splitting retains arc IDs, transfer scope, and snapshot identity',()=>{
  const g=graph();
  const route=findRoute(g,'in_room','out_c','optimal');
  assert.deepEqual(route.arcIds,[T+':F',S+':F',F+':F']);
  assert.equal(route.distanceM,18);
  const split=splitRouteByType(route,g);
  assert.deepEqual(split,[{type:'transfer',nodes:['in_room','out_a'],arcIds:[T+':F'],graphRevision:'"test-etag"'},{type:'outdoor',nodes:['out_a','out_b','out_c'],arcIds:[S+':F',F+':F'],graphRevision:'"test-etag"'}]);
  assert.equal(routeArcAt(route,graph(fixture(),'"new-etag"'),0),null);
  assert.deepEqual(splitRouteByType(route,graph(fixture(),'"new-etag"')),[]);
  assert.equal(routeArcAt({...route,arcIds:[T+':R',S+':F',F+':F']},g,0),null);
});
test('renderer follows selected stair-avoid arc geometry and direction, not node-pair fallback',()=>{
  const g=graph();
  const result=findRoute(g,'out_a','out_b','stairs_avoid');
  const drawn=[];
  globalThis.L={polyline:(points,options)=>({addTo:()=>{drawn.push({points,options});return {points,options};}})};
  try{
    assert.equal(drawPath({},result,g).length,1);
    assert.deepEqual(drawn[0].points.slice(1,-1),g.arcMap.get(W+':F').path_points);
    drawn.length=0;
    const reverse=findRoute(g,'out_b','out_a','stairs_avoid');
    assert.equal(drawPath({},reverse,g).length,1);
    assert.deepEqual(drawn[0].points.slice(1,-1),g.arcMap.get(W+':R').path_points);
    assert.deepEqual(drawPath({},result,graph(fixture(),'"stale"')),[]);
    assert.deepEqual(drawPath({},result.path,g),[]);
  }finally{delete globalThis.L;}
});
test('shared graph builder supports same-floor and vertical indoor selected arcs',()=>{
  const f={indoor_nodes:[{id:'i1',building_id:'b',floor_id:'f',x:10,y:10},{id:'i2',building_id:'b',floor_id:'f',x:20,y:20},{id:'i3',building_id:'b',floor_id:'f2',x:20,y:20}],indoor_edges:[
    {id:S,from_node:'i1',to_node:'i2',type:'stairs',distance:2,direction:'bidirectional',path_points:[[10,10],[20,20]]},
    {id:W,from_node:'i1',to_node:'i2',type:'walk',distance:10,direction:'bidirectional',path_points:[[10,10],[10,20],[20,20]]},
    {id:T,from_node:'i2',to_node:'i3',type:'elevator',distance:4,direction:'bidirectional',path_points:null}
  ]};
  const g=buildRoutingGraph(f,{indoorOnly:true});
  const result=findRoute(g,'in_i1','in_i3','stairs_avoid');
  assert.deepEqual(result.arcIds,[W+':F',T+':F']);
  assert.deepEqual(routeArcAt(result,g,0).path_points,f.indoor_edges[1].path_points);
  assert.equal(routeArcAt(result,g,1).path_points,null);
});
test('same node / not found preserve explicit arc and metric contracts',()=>{
  const g=graph();
  const same=findRoute(g,'out_a','out_a');
  assert.deepEqual(same.arcIds,[]);assert.equal(same.distanceM,0);assert.equal(same.estimatedSeconds,0);
  const missing=findRoute(g,'out_a','not-found');
  assert.equal(missing.found,false);assert.deepEqual(missing.arcIds,[]);assert.equal(missing.distanceM,null);
});
test('graph builder refuses duplicate physical IDs and orphaned endpoints',()=>{
  const f=fixture();f.outdoor_edges[1].id=S;
  assert.throws(()=>graph(f),/Duplicate physical/);
  const missing=fixture();missing.outdoor_edges[0].to_node='unknown';
  assert.throws(()=>graph(missing),/endpoint missing/);
});
test('worker structured-clone preserves arc identity and exact route result',async()=>{
  const messages=[];
  globalThis.self={postMessage:message=>messages.push(structuredClone(message))};
  try{
    await import('../../js/campus/pathWorker.js?arc-identity-test');
    const g=graph();
    const compact=makeRoutingWorkerGraph(g);
    assert.equal(compact.arcMap,undefined);
    assert.equal(compact.graph.get('out_a')[0].edge.path_points,undefined);
    self.onmessage({data:structuredClone({type:'init',graphObj:compact})});
    self.onmessage({data:{type:'route-batch',requestId:1,start:'out_a',end:'out_b',modes:['optimal','stairs_avoid']}});
    assert.equal(messages[0].type,'ready');
    const result=messages[1];
    assert.deepEqual(result.results.map(r=>r.arcIds),[[S+':F'],[W+':F']]);
    assert.equal(result.results[0].graphRevision,g.snapshotRevision);
    assert.equal(result.results[1].distanceM,120);
  }finally{delete globalThis.self;}
});
