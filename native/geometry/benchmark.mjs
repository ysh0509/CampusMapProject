import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const addon = resolve(process.argv[2] || 'native/geometry/build/campus_geometry.node');
const fixtureMode=process.argv[3];
const temp=await mkdtemp(join(tmpdir(),'campus-native-experiment-'));
const src=await readFile(process.env.CAMPUS_GEOMETRY_SOURCE || new URL('../../server/outdoor-candidate-generator.mjs', import.meta.url),'utf8');
const nativeSource='import {createRequire} from "node:module";\nconst NATIVE=createRequire(import.meta.url)('+JSON.stringify(addon)+');\n'+src
  .replace(/function prepareIntersections\(paths\) \{[\s\S]*?\n\}\n\nfunction collectFirstPathCrossings/, `function prepareIntersections(paths) {
    const offsets=new Uint32Array(paths.length+1);
    let count=0;
    for(let p=0;p<paths.length;p++){offsets[p]=count;count+=paths[p].coordinates.length;}
    offsets[paths.length]=count;
    const xy=new Float64Array(count*2);
    let i=0;
    for(const path of paths)for(const coordinate of path.coordinates){xy[i++]=coordinate[0];xy[i++]=coordinate[1];}
    return {nativeKernel:NATIVE.createKernel(xy,offsets),insertions:paths.map(path=>path.coordinates.slice(1).map(()=>[]))};
  }

function collectFirstPathCrossings`)
  .replace(/function collectFirstPathCrossings\(state, firstPath\) \{[\s\S]*?\n\}\n\nfunction expandIntersections/,`function collectFirstPathCrossings(state, firstPath) {
    const hits=NATIVE.collect(state.nativeKernel,firstPath);
    for(let i=0;i<hits.length;i+=7){
      const coordinate=[hits[i+5],hits[i+6]];
      state.insertions[firstPath][hits[i]].push({fraction:hits[i+3],coordinate});
      state.insertions[hits[i+1]][hits[i+2]].push({fraction:hits[i+4],coordinate});
    }
  }

function expandIntersections`)
  .replaceAll('return expandIntersections(paths, state.insertions);','NATIVE.dispose(state.nativeKernel);\n  return expandIntersections(paths, state.insertions);');
assert(nativeSource.includes('const offsets=new Uint32Array')&&nativeSource.includes('const hits=NATIVE.collect')&&nativeSource.includes('NATIVE.dispose(state.nativeKernel)'));
const nativeFile=join(temp,'experiment.mjs'),jsFile=join(temp,'original.mjs');
await writeFile(nativeFile,nativeSource);await writeFile(jsFile,src);
let state=123;const rand=()=>((state=Math.imul(state,1664525)+1013904223|0)>>>0)/2**32;
function points(seed,paths,N){
 state=seed;
 return Array.from({length:paths},(_,p)=>{
  const x=126.998+rand()*.008,y=37.555+rand()*.008;
  return {id:'p'+p,coordinates:Array.from({length:N},(_,i)=>[x+i*.000009+rand()*.00002,y+i*.000008+rand()*.00002])};
 });
}
function grid(n){return [...Array.from({length:n},(_,i)=>({id:'h'+i,coordinates:[[126.998,37.555+i*.00002],[127.004,37.555+i*.00002]]})),...Array.from({length:n},(_,i)=>({id:'v'+i,coordinates:[[126.998+i*.00002,37.554],[126.998+i*.00002,37.561]]}))]}
const fixtures={'sparse60x12':points(77,60,12),'sparse200x15':points(1,200,15),'sparse350x20':points(2,350,20),'crossingGrid30':grid(30),'crossingGrid120':grid(120)};
const options={mergeDistanceM:6,turnThresholdDeg:30};
const median=a=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)];
try{
 if(fixtureMode==='child'){
   const mode=process.argv[4],label=process.argv[5];
   const t0=performance.now();const api=await import(pathToFileURL(mode==='native'?nativeFile:jsFile).href);
   const importMs=performance.now()-t0;global.gc?.();
   const preRss=process.memoryUsage().rss;let result;
   const t=performance.now();result=api.generateNodeCandidates(fixtures[label],options);const ms=performance.now()-t;
   console.log(JSON.stringify({importMs,ms,preRss,postRss:process.memoryUsage().rss,maxRSSKiB:process.resourceUsage().maxRSS,outputBytes:Buffer.byteLength(JSON.stringify(result))}));
 }else{
   const base=await import(pathToFileURL(jsFile).href),native=await import(pathToFileURL(nativeFile).href);
   const N=createRequire(import.meta.url)(addon);
   const k=N.createKernel(new Float64Array([126.9,37.5,127,37.6]),new Uint32Array([0,2]));
   for(const v of [-1,0xffffffff,0.1,NaN,Infinity,1])assert.throws(()=>N.collect(k,v));
   assert.throws(()=>N.collect({},0));N.dispose(k);N.dispose(k);assert.throws(()=>N.collect(k,0));
   assert.throws(()=>N.createKernel(new Float64Array([0,0,1,1]),new Uint32Array([0,2])));
   let count=0;
   for(let seed=1;seed<=30;seed++){
     const path=points(seed,10,8);
     if(seed%2===0)path.push({id:'p1',coordinates:path[1].coordinates.map(v=>[...v])});
     if(seed%3===0)path.push({id:'vertical',coordinates:[[127.002,37.555],[127.002,37.563]]});
     if(seed%5===0)path.push({id:'horizontal',coordinates:[[126.998,37.559],[127.006,37.559]]});
     for(const radius of [0,.05,1,6,23,100,1e6,-1,Infinity,NaN])for(const candidateMode of ['ALL','INTERSECTIONS_ONLY']){
       const opts={mergeDistanceM:radius,turnThresholdDeg:seed%3*20,candidateMode};
       const expected=base.generateNodeCandidates(path,opts);
       assert.deepEqual(native.generateNodeCandidates(path,opts),expected);
       assert.deepEqual(await native.generateNodeCandidatesAsync(path,opts),expected);
       count++;
     }
   }
   console.error(count,'sync + async fixtures exact');
   for(let seed=0;seed<300;seed++){
     state=seed+100;const paths=[];const x=126.8+rand()*.1,y=37.4+rand()*.1;
     for(let i=0;i<12;i++){
       let coordinates;
       if(seed%3===0)coordinates=Array.from({length:5},()=>[126.8+rand()*.4,37.4+rand()*.35]);
       else if(seed%3===1){const eps=10**(-3-seed%12),delta=rand()*.2+.0001;coordinates=[[x+rand()*eps,y+rand()*eps],[x+delta,y+delta+rand()*eps]]}
       else coordinates=Array.from({length:6},()=>[x+rand()*.000001,y+rand()*.000001]);
       paths.push({id:seed%9===0?'duplicate':String(i),coordinates});
     }
     for(const mergeDistanceM of [.01,6,100]){
       const opts={mergeDistanceM,turnThresholdDeg:30};
       assert.deepEqual(native.generateNodeCandidates(paths,opts),base.generateNodeCandidates(paths,opts));
     }
   }
   console.error('900 long, near-parallel and dense fixtures exact');
   const results={node:process.version,arch:process.arch,sourceSHA256:createHash('sha256').update(src).digest('hex'),differential:{syncAndAsync:count,syncLongDense:900},fixtures:{}};
   for(const [label,paths] of Object.entries(fixtures)){
     const row={points:paths.reduce((sum,p)=>sum+p.coordinates.length,0)};
     for(const method of ['generateNodeCandidates','generateNodeCandidatesAsync']){
       const expected=await base[method](paths,options);assert.deepEqual(await native[method](paths,options),expected);
       const js=[],cpp=[];
       for(let i=0;i<7;i++){
         for(const [api,samples] of i%2?[[native,cpp],[base,js]]:[[base,js],[native,cpp]]){
           const t=performance.now();const output=await api[method](paths,options);samples.push(performance.now()-t);assert.deepEqual(output,expected);
         }
       }
       row[method]={jsMedianMs:median(js),cppMedianMs:median(cpp),allJsMs:js,allCppMs:cpp};
       console.error(label,method,'JS',median(js),'C++',median(cpp));
     }
     row.isolatedProcess={};
     for(const mode of ['js','native']){
       row.isolatedProcess[mode]=Array.from({length:3},()=>{
         const p=spawnSync(process.execPath,['--expose-gc',process.argv[1],addon,'child',mode,label],{encoding:'utf8'});
         assert.equal(p.status,0,p.stderr);return JSON.parse(p.stdout);
       });
     }
     results.fixtures[label]=row;
   }
   console.log(JSON.stringify(results,null,2));
 }
}finally{await rm(temp,{force:true,recursive:true})}
