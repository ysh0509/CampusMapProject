// Usage: node database/tests/outdoor-visibility-cache-benchmark.mjs /path/to/pre-cache-outdoor-walkable-areas.js
// Reference source SHA-1 blob must be 421e1842483b94be3c28c9b7a0dc79ce6ecbbf40.
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import * as current from '../../js/campus/outdoor-walkable-areas.js';
const baselineFile=process.argv[2]||fileURLToPath(new URL('./fixtures/outdoor-walkable-precache.mjs',import.meta.url));
assert.ok(baselineFile,'Supply the exact pre-cache source file.');
const raw=readFileSync(baselineFile);
const blobSha=createHash('sha1').update('blob '+raw.length+'\0').update(raw).digest('hex');
assert.equal(blobSha,'421e1842483b94be3c28c9b7a0dc79ce6ecbbf40','Unexpected reference source');
const temp=mkdtempSync(join(tmpdir(),'outdoor-cache-bench-'));
process.on('exit',()=>rmSync(temp,{recursive:true,force:true}));
const path=join(temp,'original.mjs');
writeFileSync(path,raw.toString('utf8').replace("'./walkable-areas.js'",JSON.stringify(new URL('../../js/campus/walkable-areas.js',import.meta.url).href)));
const old=await import(pathToFileURL(path).href);
const xy=(x,y)=>[126.998+x*.00001,37.558+y*.00001];
function circle(n,x,y,rx,ry){
 const points=Array.from({length:n},(_,i)=>xy(x+rx*Math.cos(i*2*Math.PI/n),y+ry*Math.sin(i*2*Math.PI/n)));
 return [...points,points[0]];
}
function fixture(hole,closure){
 const polygon={type:'Polygon',coordinates:[circle(64,50,50,48,48),...(hole?[circle(28,50,50,13,16)]:[])]};
 const portals=[{id:'a',point:xy(12,50)},{id:'b',point:xy(88,50)}];
 return {
  outdoor_nodes:portals.map(p=>({id:p.id,lng:p.point[0],lat:p.point[1]})),outdoor_edges:[],
  outdoor_walkable_areas:[{id:hole?'hole':'closure',polygon,portals,congestion:.2}],
  construction_zones:closure?[{geometry:{type:'Polygon',coordinates:[circle(28,50,50,11,18)]}}]:[]
 };
}
function request(module,tables,i){
 const a=xy(18+i*.11,43+i*.13),b=xy(82-i*.12,56-i*.07);
 const start=module.attachTemporaryOutdoorAreaPoint(tables,{lng:a[0],lat:a[1],key:'start'});
 assert.ok(start,'start attach failed');
 const end=module.attachTemporaryOutdoorAreaPoint(start.tables,{lng:b[0],lat:b[1],key:'end'});
 assert.ok(end,'end attach failed');
 return module.expandOutdoorWalkableAreas(end.tables);
}
const median=x=>[...x].sort((a,b)=>a-b)[Math.floor(x.length/2)];
const measurements=[];
for(const [name,tables] of [['hole',fixture(true,false)],['closure',fixture(false,true)],['hole+closure',fixture(true,true)]]){
 // Verify cold exact parity, then alternate actual repeated request timings.
 const coldBefore=performance.now(),coldA=request(old,tables,0),coldOriginal=performance.now()-coldBefore;
 const coldAfter=performance.now(),coldB=request(current,tables,0),coldCurrent=performance.now()-coldAfter;
 assert.deepEqual(coldA,coldB);
 const before=[],after=[];
 for(let i=1;i<=9;i++){
  let a,b;
  for(const [module,times,which] of i%2?[[old,before,'a'],[current,after,'b']]:[[current,after,'b'],[old,before,'a']]){
   const start=performance.now(),result=request(module,tables,i);times.push(performance.now()-start);
   if(which==='a')a=result;else b=result;
  }
  assert.deepEqual(a,b);
 }
 measurements.push({name,coldSingleOriginalMs:coldOriginal,coldSingleCurrentMs:coldCurrent,before,after,medianOriginalMs:median(before),medianCurrentMs:median(after),percentReduction:(1-median(after)/median(before))*100,derivedEdgeCount:coldA.outdoor_edges.length,requests:9});
 // Repeat after actual source object mutations. Never compare only count.
 const changed=structuredClone(tables);
 changed.outdoor_walkable_areas[0].polygon.coordinates[0]=circle(64,50,50,45,45);
 assert.deepEqual(request(old,changed,1),request(current,changed,1));
 changed.outdoor_walkable_areas[0].polygon.coordinates[0]=circle(64,50,50,44,44);
 assert.deepEqual(request(old,changed,2),request(current,changed,2));
 changed.construction_zones.push({geometry:{type:'Polygon',coordinates:[circle(16,50,70,8,6)]}});
 assert.deepEqual(request(old,changed,3),request(current,changed,3));
}
console.log(JSON.stringify({baselineBlobSha1:blobSha,method:'Exact deep equality per cold/repeated/mutated request. Each request attaches two unique temporary points, verifies reachability and expands complete local adjacency. Alternating order; synthetic CPU/wall-clock, not operating SLA.',measurements,cacheEntries:current.outdoorVisibilityCacheStats()},null,2));
