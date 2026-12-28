import assert from 'node:assert/strict';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

// Usage: git show <baseline>:server/outdoor-candidate-generator.mjs > /tmp/baseline.mjs
// node database/tests/proximity-index-benchmark.mjs /tmp/baseline.mjs
const basePath = resolve(process.argv[2]);
const fixtureMode=process.argv[3];
const temp=await mkdtemp(join(tmpdir(),'campus-proximity-index-'));
const src=await readFile(basePath,'utf8');
const candidate=await readFile(new URL('../../server/outdoor-candidate-generator.mjs', import.meta.url),'utf8');
const newFile=join(temp,'candidate.mjs'),jsFile=join(temp,'original.mjs');
await writeFile(newFile,candidate);await writeFile(jsFile,src);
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
   const t0=performance.now();const api=await import(pathToFileURL(mode==='new'?newFile:jsFile).href);
   const importMs=performance.now()-t0;global.gc?.();
   const preRss=process.memoryUsage().rss;let result;
   const t=performance.now();result=api.generateNodeCandidates(fixtures[label],options);const ms=performance.now()-t;
   console.log(JSON.stringify({importMs,ms,preRss,postRss:process.memoryUsage().rss,maxRSSKiB:process.resourceUsage().maxRSS,outputBytes:Buffer.byteLength(JSON.stringify(result))}));
 }else{
   const base=await import(pathToFileURL(jsFile).href),optimized=await import(pathToFileURL(newFile).href);
   let count=0;
   for(let seed=1;seed<=30;seed++){
     const path=points(seed,10,8);
     if(seed%2===0)path.push({id:'p1',coordinates:path[1].coordinates.map(v=>[...v])});
     if(seed%3===0)path.push({id:'vertical',coordinates:[[127.002,37.555],[127.002,37.563]]});
     if(seed%5===0)path.push({id:'horizontal',coordinates:[[126.998,37.559],[127.006,37.559]]});
     for(const radius of [0,.05,1,6,23,100,1e6,-1,Infinity,NaN])for(const candidateMode of ['ALL','INTERSECTIONS_ONLY']){
       const opts={mergeDistanceM:radius,turnThresholdDeg:seed%3*20,candidateMode};
       const expected=base.generateNodeCandidates(path,opts);
       assert.deepEqual(optimized.generateNodeCandidates(path,opts),expected);
       assert.deepEqual(await optimized.generateNodeCandidatesAsync(path,opts),expected);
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
       assert.deepEqual(optimized.generateNodeCandidates(paths,opts),base.generateNodeCandidates(paths,opts));
     }
   }
   console.error('900 long, near-parallel and dense fixtures exact');
   const edgePaths=[
     {id:'a',coordinates:[[126.8,37.4],[126.8,37.4],[126.800001,37.400001],[126.800002,37.4]]},
     {id:'b',coordinates:[[126.800002,37.4],[126.800000999,37.400001],[126.8,37.4]]},
     {id:'c',coordinates:[[126.8000005,37.400001],[126.8000015,37.39999999999999+1e-12]]},
     {id:'a',coordinates:[[126.8,37.4],[126.800002,37.4000001]]}
   ];
   let boundaryCases=0;
   for(const mergeDistanceM of [0,-0,1e-12,1e-8,8e-8,8.000001e-8,.01,.05,.1,1,6,1e8,-1,Infinity,NaN]){
     for(const candidateMode of ['ALL','INTERSECTIONS_ONLY']){
       const opts={mergeDistanceM,candidateMode,turnThresholdDeg:0};
       const expected=base.generateNodeCandidates(edgePaths,opts);
       assert.deepEqual(optimized.generateNodeCandidates(edgePaths,opts),expected);
       const oldProgress=[],newProgress=[];
       assert.deepEqual(await optimized.generateNodeCandidatesAsync(edgePaths,opts,e=>newProgress.push(e)),await base.generateNodeCandidatesAsync(edgePaths,opts,e=>oldProgress.push(e)));
       assert.deepEqual(newProgress,oldProgress);boundaryCases++;
     }
   }
   const results={node:process.version,arch:process.arch,sourceSHA256:createHash('sha256').update(src).digest('hex'),candidateSHA256:createHash('sha256').update(candidate).digest('hex'),differential:{syncAndAsync:count,syncLongDense:900,boundaryCases},fixtures:{}};
   for(const [label,paths] of Object.entries(fixtures)){
     const row={points:paths.reduce((sum,p)=>sum+p.coordinates.length,0)};
     for(const method of ['generateNodeCandidates','generateNodeCandidatesAsync']){
       const expected=await base[method](paths,options);assert.deepEqual(await optimized[method](paths,options),expected);
       const js=[],newJs=[];
       for(let i=0;i<7;i++){
         for(const [api,samples] of i%2?[[optimized,newJs],[base,js]]:[[base,js],[optimized,newJs]]){
           const t=performance.now();const output=await api[method](paths,options);samples.push(performance.now()-t);assert.deepEqual(output,expected);
         }
       }
       row[method]={jsMedianMs:median(js),newMedianMs:median(newJs),allJsMs:js,allNewMs:newJs};
       console.error(label,method,'JS',median(js),'new JS',median(newJs));
     }
     row.isolatedProcess={};
     for(const mode of ['js','new']){
       row.isolatedProcess[mode]=Array.from({length:3},()=>{
         const p=spawnSync(process.execPath,['--expose-gc',process.argv[1],basePath,'child',mode,label],{encoding:'utf8'});
         assert.equal(p.status,0,p.stderr);return JSON.parse(p.stdout);
       });
     }
     results.fixtures[label]=row;
   }
   console.log(JSON.stringify(results,null,2));
 }
}finally{await rm(temp,{force:true,recursive:true})}
