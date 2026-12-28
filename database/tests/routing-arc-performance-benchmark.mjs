import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { serialize } from 'node:v8';
import { performance } from 'node:perf_hooks';
import { buildRoutingGraph,makeRoutingWorkerGraph } from '../../js/campus/graph_manager.js';
import { findRoutes } from '../../js/campus/pathfinder.js';

// Pre-arc identity branch head. Optional local equivalent commit can be passed.
const baseline=process.argv[2]||'0319b36eb9c428655312c7d24af64f483885cd32';
const root=fileURLToPath(new URL('../../',import.meta.url)),temp=mkdtempSync(join(tmpdir(),'campus-arc-bench-'));
process.on('exit',()=>rmSync(temp,{recursive:true,force:true}));
async function oldModule(source,name){
  let content=execFileSync('git',['show',`${baseline}:${source}`],{cwd:root}).toString('utf8');
  content=content.replace("'./local-data.js'",JSON.stringify(new URL('../../js/campus/local-data.js',import.meta.url).href));
  const p=join(temp,name);writeFileSync(p,content);return import(pathToFileURL(p).href);
}
const oldGraphModule=await oldModule('js/campus/graph_manager.js','graph.mjs');
const oldRouteModule=await oldModule('js/campus/pathfinder.js','route.mjs');
const fixture=n=>{
  const outdoor_nodes=[],outdoor_edges=[];
  for(let i=0;i<n;i+=1){
    const lng=126.9+i*.000003;
    outdoor_nodes.push({id:String(i),name:'node '+i,lat:37.55,lng,elevation:i/100});
    for(let jump=1;jump<=2;jump+=1){
      if(i+jump>=n)continue;
      const path_points=Array.from({length:16},(_,k)=>[37.55,lng+(jump*.000003)*k/15]);
      outdoor_edges.push({id:String(i*2+jump).padStart(12,'0'),from_node:String(i),to_node:String(i+jump),direction:'bidirectional',type:'walk',distance:jump+.03+(i%11)*.01,path_points,elevation_diff:jump/100,congestion:(i%5)*.01});
    }
  }
  return {outdoor_nodes,outdoor_edges,indoor_nodes:[],indoor_edges:[],transfer_edges:[]};
};
const modes=['optimal','fastest','stairs_avoid'];
const pickLegacy=r=>(({arcIds,distanceM,estimatedSeconds,graphRevision,...old})=>old)(r);
function verifyRoute(legacy,newResults,graph){
  assert.deepEqual(newResults.map(pickLegacy),legacy);
  for(const r of newResults){
    assert.equal(r.arcIds.length,r.path.length-1);
    r.arcIds.forEach((arcId,i)=>{
      const arc=graph.arcMap.get(arcId);assert.equal(arc.from,r.path[i]);assert.equal(arc.to,r.path[i+1]);
    });
  }
}
const median=arr=>[...arr].sort((a,b)=>a-b)[Math.floor(arr.length/2)];
async function pair(name,oldFn,newFn,repetitions=7){
  await oldFn();await newFn();
  const oldTimes=[],newTimes=[];
  for(let i=0;i<repetitions;i+=1){
    for(const [fn,times] of i%2?[[newFn,newTimes],[oldFn,oldTimes]]:[[oldFn,oldTimes],[newFn,newTimes]]){
      global.gc?.();const t=performance.now();await fn();times.push(performance.now()-t);
    }
  }
  console.log(JSON.stringify({name,oldTimes,newTimes,medianBefore:median(oldTimes),medianAfter:median(newTimes),repetitions}));
}
for(const n of [3000,12000]){
  const tables=fixture(n);
  const old=await oldGraphModule.loadGraph({tables});
  const current=buildRoutingGraph(tables);
  const compact=makeRoutingWorkerGraph(current);
  const loadOld=()=>oldGraphModule.loadGraph({tables}),loadNew=()=>buildRoutingGraph(tables);
  await pair(`build ${n} nodes`,loadOld,loadNew);
  await pair(`worker input build+clone ${n} nodes`,()=>structuredClone(old),()=>structuredClone(makeRoutingWorkerGraph(current)));
  const sizes={old:serialize(old).byteLength,newFull:serialize(current).byteLength,newCompact:serialize(compact).byteLength};
  console.log(JSON.stringify({name:`worker serialized bytes ${n} nodes`,sizes,physicalEdges:tables.outdoor_edges.length,arcs:current.arcMap.size,geometryPointsPerEdge:16}));
  for(const end of [20,n-1]){
    const start='out_0',goal='out_'+end;
    const original=oldRouteModule.findRoutes(old,start,goal,modes,{algorithm:'dijkstra'});
    const now=findRoutes(current,start,goal,modes,{algorithm:'dijkstra'});
    verifyRoute(original,now,current);
    assert.deepEqual(findRoutes(structuredClone(compact),start,goal,modes,{algorithm:'dijkstra'}),now);
    await pair(`route ${n} nodes to ${end} (3 profiles, Dijkstra)`,()=>oldRouteModule.findRoutes(old,start,goal,modes,{algorithm:'dijkstra'}),()=>findRoutes(compact,start,goal,modes,{algorithm:'dijkstra'}),9);
  }
}
