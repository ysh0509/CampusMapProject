import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadCampusMapContext} from '../../server/campus-outdoor-survey.mjs';
import {localRuntimeStatus} from '../../server/local-runtime-status.mjs';
import {loadReferenceContextData} from '../../js/campus/runtime-mode.js';
import {loadCampusSnapshot,loadPublicCampusSnapshot,referenceOnlySnapshot} from '../../js/campus/local-data.js';
import {buildRoutingGraph} from '../../js/campus/graph_manager.js';

const json=(v,status=200,headers={})=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json',...headers}});
const live={source:'LOCAL_POSTGRESQL',tables:Object.fromEntries(Object.keys(referenceOnlySnapshot.tables).map(k=>[k,[]]))};

test('bundled context is exact evidence projection and has no routing eligibility',async()=>{
 const data=JSON.parse(await readFile(new URL('../../assets/reference/context.json',import.meta.url),'utf8'));
 assert.deepEqual(data,await loadCampusMapContext());assert.equal(data.routingEligible,false);assert.equal(data.footprints.length,31);assert.ok(data.paths.length>200);assert.ok(Object.values(data.surrounding.roads).flat().length>400);
});
test('API failure gives same-origin reference context, not a route disclosure',async()=>{
 const original=globalThis.fetch;const seen=[];const data=JSON.parse(await readFile(new URL('../../assets/reference/context.json',import.meta.url),'utf8'));
 try{globalThis.fetch=async url=>{seen.push(String(url));return seen.length===1?json({error:'unavailable'},503):json(data);};assert.deepEqual(await loadReferenceContextData(),data);assert.equal(seen[0],'/api/campus/context');assert.match(seen[1],/assets\/reference\/context\.json$/);}finally{globalThis.fetch=original;}
});
test('strict admin read rejects DB failure; public fallback is empty and a live cache cannot escape after failure',async()=>{
 const original=globalThis.fetch;let ready=true;
 try{
  globalThis.fetch=async()=>ready?json(live,200,{ETag:'"live"'}):json({error:'offline'},503);
  const first=await loadCampusSnapshot({force:true});assert.equal(first.source,'LOCAL_POSTGRESQL');ready=false;
  const degraded=await loadPublicCampusSnapshot({force:true});assert.equal(degraded,referenceOnlySnapshot);assert.ok(degraded.referenceOnly);assert.equal(buildRoutingGraph(degraded.tables).nodeMap.size,0);assert.ok(Object.values(degraded.tables).every(v=>v.length===0));assert.ok(Object.isFrozen(degraded.tables));
  await assert.rejects(loadCampusSnapshot(),/503/);ready=true;assert.equal((await loadPublicCampusSnapshot({force:true})).source,'LOCAL_POSTGRESQL');
 }finally{globalThis.fetch=original;}
});
test('runtime reports setup, connection, schema and bootstrap states without private error data',async()=>{
 const error=Object.assign(Error('password=secret'),{code:'ECONNREFUSED'}),broken={query:async()=>{throw error;}};
 assert.equal((await localRuntimeStatus(broken)).database,'SETUP_REQUIRED');const blocked=await localRuntimeStatus(broken,{passwordConfigured:true});assert.equal(blocked.database,'UNREACHABLE');assert.ok(!JSON.stringify(blocked).includes('secret'));
 const missing={query:async()=>({rows:[{present:false}]})};assert.equal((await localRuntimeStatus(missing)).database,'SCHEMA_REQUIRED');
 const fake=ready=>({query:async(sql,args)=>sql.includes('to_regclass')?{rows:args[0].map(name=>({name,present:true}))}:{rows:[{ready}]}});
 assert.equal((await localRuntimeStatus(fake(false))).administrator,'BOOTSTRAP_REQUIRED');assert.deepEqual(await localRuntimeStatus(fake(true)),{mode:'LOCAL_NODE',database:'READY',administrator:'READY',message:'로컬 DB 및 관리자 계정 준비 완료'});
});
