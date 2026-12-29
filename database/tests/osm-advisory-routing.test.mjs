import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readBaseOsmAdvisory,readOsmAdvisory,readOsmStaticRelease,heldWayIds} from '../../server/osm-advisory-routing.mjs';
import {writeStaticRelease} from '../../server/static-map-release.mjs';
import {buildRoutingGraph} from '../../js/campus/graph_manager.js';
import {findRoutes} from '../../js/campus/pathfinder.js';
const json=async name=>JSON.parse(await readFile(new URL('../../'+name,import.meta.url)));
test('exact OSM dataset, separated advisory routes and source binding',async()=>{
 const s=await readBaseOsmAdvisory(),raw=await json('database/seed/dgu-osm-routing-source-verification.json');
 assert.deepEqual(s,await json('assets/reference/osm-routing.json'));
 assert.equal(s.source,'OSM_ADVISORY');assert.equal(s.advisory,true);
 assert.equal(s.tables.outdoor_nodes.length,238);assert.equal(s.tables.outdoor_edges.length,252);
 assert.deepEqual(s.sourceEvidence.componentSizes,[234,2,2]);
 for(const k of ['indoor_nodes','indoor_edges','transfer_edges','floors','outdoor_walkable_areas','walkable_areas'])assert.equal(s.tables[k].length,0);
 const nodes=new Map(s.tables.outdoor_nodes.map(n=>[n.id,n]));
 for(const e of s.tables.outdoor_edges){
  const a=nodes.get(e.from_node),b=nodes.get(e.to_node),w=raw.ways[e.source.wayId];
  assert.ok(!heldWayIds.has(e.source.wayId));assert.equal(e.source.version,w.version);
  assert.ok(w.nodeIds.some((id,i)=>(id===a.sourceNodeId&&w.nodeIds[i+1]===b.sourceNodeId)||(id===b.sourceNodeId&&w.nodeIds[i+1]===a.sourceNodeId)));
  assert.deepEqual(e.path_points,[[a.lat,a.lng],[b.lat,b.lng]]);
  assert.equal(e.accessibility_status,'UNKNOWN');assert.equal(e.accessible,false);
  if(e.distance<30)assert.equal(e.grade_quality,'UNKNOWN');
 }
 for(const p of s.tables.outdoor_pois.filter(p=>p.notEntrance)){const n=nodes.get(p.routing_node_id);assert.deepEqual([p.lat,p.lng],[n.lat,n.lng]);assert.ok(p.nearbyDistanceM<=25);}
 assert.ok(s.tables.outdoor_pois.some(p=>p.label==='팔정도 인근 보행 지점'));
 assert.ok(s.tables.outdoor_pois.some(p=>p.label==='대운동장 인근 보행 지점'));
 assert.equal(s.tables.outdoor_pois.find(p=>p.label==='동국대학교중문').routing_node_id,null);
 assert.ok(!nodes.has('osm-3403067522')); // Chungmuro exit 1 gap not invented
});
test('actual source route from exit 8; explicit stairs avoidance and disconnected components',async()=>{
 const s=await readOsmAdvisory(),g=buildRoutingGraph(s.tables),start='out_osm-3403067521',end='out_osm-2771834434',modes=['optimal','fastest','stairs_avoid'];
 const result=findRoutes(g,start,end,modes);
 assert.ok(result[0].found&&result[1].found);assert.ok(result[0].distanceM>500&&result[0].distanceM<1000);
 assert.equal(result[2].found,false); // only a proven stair route, not guessed bypass
 const pairs=s.tables.outdoor_edges.filter(e=>e.type!=='stairs').slice(0,10);
 for(const e of pairs)assert.ok(findRoutes(g,'out_'+e.from_node,'out_'+e.to_node,['stairs_avoid'])[0].found);
 assert.ok(!findRoutes(g,start,'out_osm-2772185607',['optimal'])[0].found);
});
test('static advisory release is explicit, content-addressed, no DB/admin data',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'osm-advisory-test-'));
 try{const dest=path.join(dir,'public'),d=await readOsmStaticRelease();await writeStaticRelease(dest,d);assert.equal(d.release.sourceMode,'OSM_ADVISORY');assert.ok(d.release.files['map-data/transit-network.json']);assert.equal(JSON.parse(await readFile(path.join(dest,'map-data/transit-network.json'),'utf8')).stations.length,21);assert.match(await readFile(path.join(dest,'index.html'),'utf8'),/OSM 실외 예상 경로 1897개/);await assert.rejects(readFile(path.join(dest,'html/admin/local/admin_dashboard.html')));assert.match(await readFile(path.join(dest,'js/campus/runtime-mode.js'),'utf8'),/"sourceMode":"OSM_ADVISORY"/);}
 finally{await rm(dir,{recursive:true,force:true});}
});

test('800m radius expansion binds every new edge to raw OSM and both stores to explicitly labeled nearby points',async()=>{
 const {readRadiusExtension}=await import('../../server/osm-radius-extension.mjs'),{extendOsmAdvisory}=await import('../../js/campus/osm-radius-graph.js');
 const base=await readBaseOsmAdvisory(),ext=await readRadiusExtension(base),s=await readOsmAdvisory(),proof=await json('database/seed/dgu-starbucks-radius-extension-evidence.json');
 assert.deepEqual(ext,await json('assets/reference/osm-radius-graph.json'));assert.deepEqual(extendOsmAdvisory(base,ext),s);
 assert.equal(s.tables.outdoor_nodes.length,1758);assert.equal(s.tables.outdoor_edges.length,1897);assert.deepEqual(s.sourceEvidence.componentSizes,[1754,2,2]);
 assert.equal(ext.scope.radiusM,800);assert.equal(ext.edges.length,1645);
 const graph=buildRoutingGraph(s.tables);
 for(const e of ext.edges){const [id,version,a,b]=e;assert.equal(proof.ways[id].version,version);assert.ok(proof.ways[id].nodeIds.some((v,i)=>v===a&&proof.ways[id].nodeIds[i+1]===b));}
 for(const store of ext.stores){const point=s.tables.outdoor_pois.find(p=>p.source_id==='store-'+store.id),near=s.tables.outdoor_pois.find(p=>p.source_id==='store-near-'+store.id);assert.equal(point.routing_node_id,null);assert.equal(near.notEntrance,true);assert.ok(findRoutes(graph,'out_'+near.routing_node_id,'out_osm-2771834434',['optimal'])[0].found);}
 assert.ok(!s.tables.outdoor_nodes.some(n=>n.id==='osm-2772185607'));
 const ctx=await json('assets/reference/context.json');assert.equal(ctx.surrounding.coverage.radiusM,800);assert.equal(ctx.surrounding.landmarks.length,2);assert.ok(Object.values(ctx.surrounding.roads).flat().length>900);
});
