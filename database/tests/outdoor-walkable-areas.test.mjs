import assert from 'node:assert/strict';
import test from 'node:test';
import {expandOutdoorWalkableAreas,attachTemporaryOutdoorAreaPoint,OUTDOOR_AREA_LIMITS} from '../../js/campus/outdoor-walkable-areas.js';
import {segmentInWalkableArea} from '../../js/campus/walkable-areas.js';
import {buildRoutingGraph} from '../../js/campus/graph_manager.js';
import {findRoute} from '../../js/campus/pathfinder.js';
const xy=(x,y)=>[126.998+x*.00001,37.558+y*.00001];
const rect=(a,b,c,d)=>[xy(a,b),xy(c,b),xy(c,d),xy(a,d),xy(a,b)];
const node=(id,p)=>({id,lat:p[1],lng:p[0],name:id});
function fixture({hole=true,zones=[]}={}){
 const a=xy(1,5),b=xy(9,5),rings=[rect(0,0,10,10),...(hole?[rect(4,3,6,7)]:[])];
 return {outdoor_nodes:[node('a',a),node('b',b)],outdoor_edges:[],indoor_nodes:[],indoor_edges:[],transfer_edges:[],construction_zones:zones,outdoor_walkable_areas:[{id:'quad',name:'Quad',polygon:{type:'Polygon',coordinates:rings},portals:[{id:'a',point:a},{id:'b',point:b}],congestion:.2}]};
}
function route(tables,a='a',b='b'){
 const g=buildRoutingGraph(expandOutdoorWalkableAreas(tables));return {g,result:findRoute(g,'out_'+a,'out_'+b,'optimal',{algorithm:'dijkstra'})};
}
test('hole requires actual boundary detour; no direct chord or fabricated elevation',()=>{
 const t=fixture(),x=expandOutdoorWalkableAreas(t),{result}=route(t);
 assert.equal(t.outdoor_edges.length,0);assert.ok(result.found);assert.ok(result.path.length>2);
 assert.ok(!x.outdoor_edges.some(e=>new Set([e.from_node,e.to_node]).size===2&&[e.from_node,e.to_node].includes('a')&&[e.from_node,e.to_node].includes('b')));
 assert.ok(x.outdoor_edges.every(e=>e.elevation_diff===null&&e.distance>0&&e.congestion===.2));
});
test('convex polygon permits direct metric segment; fixed portals remain raw ids',()=>{
 const {result}=route(fixture({hole:false}));assert.ok(result.found);assert.deepEqual(result.path,['out_a','out_b']);
 assert.ok(result.distanceM>6&&result.distanceM<8);
});
test('construction closure crossing and touching is excluded, including virtual perimeter',()=>{
 const zone={geometry:{type:'Polygon',coordinates:[rect(4,-1,6,11)]}};
 const t=fixture({hole:false,zones:[zone]}),{result}=route(t);
 assert.equal(result.found,false);
 for(const e of expandOutdoorWalkableAreas(t).outdoor_edges){
  const xs=e.path_points.map(p=>p[1]);assert.ok(Math.max(...xs)<xy(4,0)[0]||Math.min(...xs)>xy(6,0)[0]);
 }
});
test('closed areas and incorrect fixed portal binding fail closed',()=>{
 const t=fixture();t.outdoor_walkable_areas[0].state='CLOSED';assert.equal(expandOutdoorWalkableAreas(t).outdoor_edges.length,0);
 const m=fixture();m.outdoor_walkable_areas[0].portals[0].point=xy(2,5);assert.equal(expandOutdoorWalkableAreas(m).outdoor_edges.length,0);
});
test('request-local arbitrary points attach immutably with unique route and point IDs',()=>{
 const t=fixture(),p=xy(2,4),q=xy(8,6),start=attachTemporaryOutdoorAreaPoint(t,{lng:p[0],lat:p[1],key:'start'});
 assert.ok(start);assert.equal(t.outdoor_nodes.length,2);assert.equal(t.outdoor_walkable_areas[0].portals.length,2);
 const end=attachTemporaryOutdoorAreaPoint(start.tables,{lng:q[0],lat:q[1],key:'end'});assert.ok(end);
 assert.ok(route(end.tables,start.nodeId,end.nodeId).result.found);
 assert.equal(attachTemporaryOutdoorAreaPoint(end.tables,{lng:xy(2,2)[0],lat:xy(2,2)[1],key:'third'}),null);
});
test('point in hole, outside, closure, ambiguous overlap and isolated pocket rejected',()=>{
 const t=fixture();for(const p of [xy(5,5),xy(11,2)])assert.equal(attachTemporaryOutdoorAreaPoint(t,{lng:p[0],lat:p[1]}),null);
 const z={geometry:{type:'Polygon',coordinates:[rect(1.5,1.5,2.5,2.5)]}},closed=fixture({zones:[z]});
 assert.equal(attachTemporaryOutdoorAreaPoint(closed,{lng:xy(2,2)[0],lat:xy(2,2)[1]}),null);
 const ambiguous=fixture();ambiguous.outdoor_walkable_areas.push({...ambiguous.outdoor_walkable_areas[0],id:'another'});
 assert.equal(attachTemporaryOutdoorAreaPoint(ambiguous,{lng:xy(2,2)[0],lat:xy(2,2)[1]}),null);
 const pocket=fixture({hole:false,zones:[{geometry:{type:'Polygon',coordinates:[rect(2.8,-1,3.2,11)]}},{geometry:{type:'Polygon',coordinates:[rect(6.8,-1,7.2,11)]}}]});
 // Point is inside the approved area and outside both closures, but has
 // no valid route to a fixed portal, so do not present it as routable.
 assert.equal(attachTemporaryOutdoorAreaPoint(pocket,{lng:xy(5,2)[0],lat:xy(5,2)[1]}),null);
});
test('closure MultiPolygon holes: walk inside an open hole only, no crossing closure boundary',()=>{
 const t=fixture({hole:false,zones:[{geometry:{type:'MultiPolygon',coordinates:[[rect(-1,-1,11,11),rect(.5,4,9.5,6)]]}}]});
 assert.ok(route(t).result.found);
 assert.equal(attachTemporaryOutdoorAreaPoint(t,{lng:xy(2,2)[0],lat:xy(2,2)[1]}),null);
});
test('malformed zones, self-crossing rings and oversized input fail closed',()=>{
 const malformed=fixture({zones:[{geometry:{type:'Polygon',coordinates:[[[0,0],[1,1]]]}}]});assert.equal(expandOutdoorWalkableAreas(malformed).outdoor_edges.length,0);
 const self=fixture();self.outdoor_walkable_areas[0].polygon.coordinates=[[xy(0,0),xy(10,10),xy(0,10),xy(10,0),xy(0,0)]];
 assert.equal(expandOutdoorWalkableAreas(self).outdoor_edges.length,0);
 const large=fixture();large.outdoor_walkable_areas=Array.from({length:OUTDOOR_AREA_LIMITS.areas+1},(_,i)=>({...large.outdoor_walkable_areas[0],id:'a'+i}));assert.equal(expandOutdoorWalkableAreas(large).outdoor_edges.length,0);
});

test('convex fast-path exact parity with shared visibility oracle at 32/64/120 vertices',()=>{
 const R=6371008.8,rad=Math.PI/180,lat=37.558,lng=126.998;
 const project=p=>[(p[0]-lng)*R*rad*Math.cos(lat*rad),(p[1]-lat)*R*rad];
 for(const n of [32,64,120]){
  const v=Array.from({length:n},(_,i)=>[lng+Math.cos(i*2*Math.PI/n)*.0005,lat+Math.sin(i*2*Math.PI/n)*.0005]);
  const portals=[{id:'a',point:v[0]},{id:'b',point:v[n/2]}],t={outdoor_nodes:portals.map(p=>node(p.id,p.point)),outdoor_edges:[],outdoor_walkable_areas:[{id:'convex',polygon:{type:'Polygon',coordinates:[[...v,v[0]]]},portals}]};
  const x=expandOutdoorWalkableAreas(t),byId=new Map(x.outdoor_nodes.map(p=>[p.id,project([p.lng,p.lat])]));
  const mv=v.map(project),rings=[[...mv,mv[0]]],expected=new Set();
  for(let i=0;i<n;i++)for(let j=i+1;j<n;j++)if(segmentInWalkableArea(mv[i],mv[j],rings))expected.add([i,j].join(':'));
  assert.equal(x.outdoor_edges.length,expected.size);
  assert.ok(x.outdoor_edges.every(e=>segmentInWalkableArea(byId.get(e.from_node),byId.get(e.to_node),rings)));
 }
});

test('warm cached geometry invalidates in-place polygon and closure mutation, including malformed input',()=>{
 const t=fixture({hole:false,zones:[{geometry:{type:'Polygon',coordinates:[rect(20,-1,22,11)]}}]});
 assert.ok(route(t).result.found);
 // Same polygon object, changed rings: cached direct visibility must disappear.
 t.outdoor_walkable_areas[0].polygon.coordinates.push(rect(4,3,6,7));
 const hole=route(t).result;assert.ok(hole.found);assert.ok(hole.path.length>2);
 // Mutate an existing closure in-place; no stale route through the new zone.
 t.construction_zones[0].geometry.coordinates[0].splice(0,5,...rect(4,-1,6,11));
 assert.equal(route(t).result.found,false);
 t.construction_zones[0].geometry.coordinates[0].splice(0,5,...rect(20,-1,22,11));
 assert.deepEqual(route(t).result,hole);
 // A malformed closure cannot be accepted from a cache hit.
 t.construction_zones[0].geometry.coordinates[0][1]=[NaN,37];
 assert.equal(expandOutdoorWalkableAreas(t).outdoor_edges.length,0);
 t.construction_zones.length=0;
 t.outdoor_walkable_areas[0].polygon.coordinates[0][1]=null;
 assert.equal(expandOutdoorWalkableAreas(t).outdoor_edges.length,0);
});

test('portal binding, current congestion, and temporary coordinates are never reused as cached authority',()=>{
 const t=fixture(),p=xy(2,4),q=xy(2,6);
 const a=attachTemporaryOutdoorAreaPoint(t,{lng:p[0],lat:p[1],key:'start'}),b=attachTemporaryOutdoorAreaPoint(t,{lng:q[0],lat:q[1],key:'start'});
 assert.ok(a&&b);
 const ag=expandOutdoorWalkableAreas(a.tables),bg=expandOutdoorWalkableAreas(b.tables);
 assert.notDeepEqual(ag.outdoor_edges.filter(e=>e.from_node===a.nodeId||e.to_node===a.nodeId),bg.outdoor_edges.filter(e=>e.from_node===b.nodeId||e.to_node===b.nodeId));
 t.outdoor_walkable_areas[0].congestion=.9;
 assert.ok(expandOutdoorWalkableAreas(t).outdoor_edges.every(e=>e.congestion===.9));
 t.outdoor_nodes[0].lng+=.0001;
 assert.equal(expandOutdoorWalkableAreas(t).outdoor_edges.length,0);
});

test('cache limits bounded across many unrelated reviewed geometries',async()=>{
 const {outdoorVisibilityCacheStats,OUTDOOR_VISIBILITY_CACHE_LIMITS}=await import('../../js/campus/outdoor-walkable-areas.js');
 for(let i=0;i<20;i++){
  const t=fixture({zones:[{geometry:{type:'Polygon',coordinates:[rect(20+i,-1,22+i,11)]}}]});
  t.outdoor_walkable_areas[0].polygon.coordinates[1]=rect(4,3,6,7+i*.02);
  assert.ok(expandOutdoorWalkableAreas(t).outdoor_edges.length>0);
 }
 const stats=outdoorVisibilityCacheStats();
 for(const [name,count] of Object.entries(stats))assert.ok(count<=OUTDOOR_VISIBILITY_CACHE_LIMITS[name]);
});
