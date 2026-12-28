import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as newR from '../../js/campus/pathfinder.js';
import * as newG from '../../server/outdoor-candidate-generator.mjs';

// Usage: node database/tests/routing-candidate-benchmark.mjs [baseline-commit]
// The original source is loaded from the immutable Git commit, not copied into
// the application. Timings are in-process CPU/wall-clock samples, not SLA.
const baseline = process.argv[2] || 'bfb5c78344a468fce90ff6a9df011b177affe74a';
const root = fileURLToPath(new URL('../../',import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'campus-benchmark-'));
process.on('exit', () => rmSync(temp, { recursive:true,force:true }));
function baselineModule(sourceName,destName) {
  const path=join(temp,destName);
  writeFileSync(path,execFileSync('git',['show',`${baseline}:${sourceName}`],{cwd:root}));
  return import(pathToFileURL(path).href);
}
const oldR = await baselineModule('js/campus/pathfinder.js','pathfinder.mjs');
const oldG = await baselineModule('server/outdoor-candidate-generator.mjs','candidate-generator.mjs');
let state=123;
const rand=()=>((state=Math.imul(state,1664525)+1013904223|0)>>>0)/2**32;
function points(seed,paths,N){
 state=seed;
 return Array.from({length:paths},(_,p)=>{
  const x=126.998+rand()*.008,y=37.555+rand()*.008;
  return {id:'p'+p,coordinates:Array.from({length:N},(_,i)=>[x+i*.000009+rand()*.00002,y+i*.000008+rand()*.00002])};
 });
}
let count=0;
for(let seed=1;seed<=30;seed++){
 const path=points(seed,10,8);
 if(seed%2===0)path.push({id:'p1',coordinates:path[1].coordinates.map(v=>[...v])});
 if(seed%3===0)path.push({id:'vertical',coordinates:[[127.002,37.555],[127.002,37.563]]});
 if(seed%5===0)path.push({id:'horizontal',coordinates:[[126.998,37.559],[127.006,37.559]]});
 for(const radius of [0,0.05,1,6,23,100,1e6,-1,Infinity,NaN]){
  for(const mode of ['ALL','INTERSECTIONS_ONLY']){
   const options={mergeDistanceM:radius,turnThresholdDeg:seed%3*20,candidateMode:mode};
   const expected=oldG.generateNodeCandidates(path,options);
   const actual=newG.generateNodeCandidates(path,options);
   assert.deepEqual(actual,expected, 'seed '+seed+' radius '+radius+' mode '+mode);
   assert.deepEqual(await newG.generateNodeCandidatesAsync(path,options), expected);
   count++;
  }
 }
}
console.log('node generation differential',count,'fixtures sync+async');
// Longer, almost parallel and densely overlapping segments exercise
// conservative broad-phase bounds and first-in-order merge semantics.
for (let seed = 0; seed < 300; seed += 1) {
  state = seed + 100;
  const paths = [];
  const x = 126.8 + rand() * .1, y = 37.4 + rand() * .1;
  for (let i = 0; i < 12; i += 1) {
    let coordinates;
    if (seed % 3 === 0) {
      coordinates = Array.from({ length: 5 }, () => [126.8 + rand() * .4, 37.4 + rand() * .35]);
    } else if (seed % 3 === 1) {
      const eps = 10 ** (-3 - seed % 12), delta = rand() * .2 + .0001;
      coordinates = [[x + rand() * eps, y + rand() * eps], [x + delta, y + delta + rand() * eps]];
    } else {
      coordinates = Array.from({ length: 6 }, () => [x + rand() * .000001, y + rand() * .000001]);
    }
    paths.push({ id: seed % 9 === 0 ? 'duplicate' : String(i), coordinates });
  }
  for (const mergeDistanceM of [.01, 6, 100]) {
    const options = { mergeDistanceM, turnThresholdDeg: 30 };
    assert.deepEqual(newG.generateNodeCandidates(paths, options), oldG.generateNodeCandidates(paths, options));
  }
}
console.log('900 long, near parallel & dense fixtures exact');

function graphFixture(n,seed,transit){
 state=seed;
 const graph=new Map(),nodeMap=new Map();
 for(let i=0;i<n;i++){
  nodeMap.set('n'+i,{type:'outdoor',lat:37.55+i*.000001,lng:126.99+i*.000001});
  const neighbors=[];
  for(let j=1;j<5;j++)if(i+j<n)neighbors.push({to:'n'+(i+j),edge:{distance:rand()*4+1,edgeType:transit&&(i===n-3)?'subway':rand()<.1?'stairs':'walk',congestion:rand(),elevation_diff:rand()-.5}});
  if(i>1) neighbors.push({to:'n'+(i-2),edge:{distance:3}});
  graph.set('n'+i,neighbors);
 }
 return {graph,nodeMap};
}
let rcount=0;const profiles=['optimal','fastest','stairs_avoid','unknown'];
for(let s=1;s<=35;s++){
 for(const transit of [false,true]){
  const g=graphFixture(200,s,transit);
  for(const goal of ['n1','n80','n195','n0','missing']){
   for(const algorithm of ['astar','dijkstra']){
    assert.deepEqual(newR.findRoutes(g,'n0',goal,profiles,{algorithm}),oldR.findRoutes(g,'n0',goal,profiles,{algorithm}));
    rcount++;
   }
  }
 }
}
console.log('route batches differential',rcount);
function median(a){return [...a].sort((a,b)=>a-b)[Math.floor(a.length/2)]}
async function benchmark(label,oldF,newF,n){
 const base=await oldF(),actual=await newF();assert.deepEqual(base,actual);
 const orig=[],opt=[];
 for(let i=0;i<n;i++){
  for(const [f,arr] of (i%2===0?[[oldF,orig],[newF,opt]]:[[newF,opt],[oldF,orig]])){
   const t=performance.now();const result=await f();arr.push(performance.now()-t);assert.deepEqual(result,base);
  }
 }
 console.log(label,JSON.stringify({orig,opt,medianOld:median(orig),medianNew:median(opt),n}));
}
for(const [P,N] of [[60,12],[200,15],[350,20]]){
 const input=points(123,P,N);
 await benchmark('node sync '+P+'x'+N,()=>oldG.generateNodeCandidates(input),()=>newG.generateNodeCandidates(input),5);
 if(P===200)await benchmark('node async '+P+'x'+N,()=>oldG.generateNodeCandidatesAsync(input),()=>newG.generateNodeCandidatesAsync(input),5)
}
for(const [n,goal,algo] of [[30000,'n20','astar'],[30000,'n20','dijkstra'],[10000,'n9999','astar']]){
 const g=graphFixture(n,123,false);
 await benchmark('route 3 profiles '+n+' '+goal+' '+algo,()=>oldR.findRoutes(g,'n0',goal,profiles.slice(0,3),{algorithm:algo}),()=>newR.findRoutes(g,'n0',goal,profiles.slice(0,3),{algorithm:algo}),9)
}
