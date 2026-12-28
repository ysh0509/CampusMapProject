// Run only on a freshly prepared disposable DB/server. Adds synthetic rows.
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { loadGraph } from '../../js/campus/graph_manager.js';
import { findRoutes } from '../../js/campus/pathfinder.js';
import { insertNodeCandidateBatches } from '../../server/candidate-persistence.mjs';
import { performance } from 'node:perf_hooks';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_(?:e2e|smoke)_/.test(process.env.LOCAL_DB_NAME||''))throw Error('A fresh explicitly disposable database is required');
const pool=new Pool({host:'127.0.0.1',port:Number(process.env.LOCAL_DB_PORT||55432),database:process.env.LOCAL_DB_NAME,user:'campus_flow',password:process.env.LOCAL_DB_PASSWORD});
const origin=`http://127.0.0.1:${process.env.LOCAL_VALIDATION_PORT||4174}`;
const checks=[];const mark=name=>{checks.push(name);console.log('PASS',name);};
async function call(uri,body,expected=200){const response=await fetch(origin+uri,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Local-Validation':'true'},body:JSON.stringify(body)});const json=await response.json();assert.equal(response.status,expected,JSON.stringify(json));return json;}
const route='/api/local/outdoor-candidates';
try{
 const initial=await call('/api/campus/snapshot');assert.equal(initial.tables.outdoor_nodes.length,0);assert.equal(initial.tables.outdoor_edges.length,0);mark('fresh DB public snapshot');
 const paths=[{id:'SYNTHETIC-E2E-MAIN',coordinates:[[126.9980,37.5585],[126.9983,37.5585],[126.9986,37.5585]]},{id:'SYNTHETIC-E2E-CROSS',coordinates:[[126.9983,37.5584],[126.9983,37.5587]]}];
 const job=await call(route+'/generate-nodes',{paths,options:{candidateMode:'ALL',mergeDistanceM:1}},202);
 let state;for(let i=0;i<100;i++){state=await call(route+'/jobs/'+job.jobId);if(state.status==='SUCCEEDED')break;if(state.status==='FAILED')throw Error(state.message);await new Promise(r=>setTimeout(r,50));}
 assert.equal(state.status,'SUCCEEDED');assert.ok(state.candidateCount>=4);mark('async generation and batch persist');
 const dash=await call(route);const nodes=dash.candidates.filter(c=>c.entity_kind==='NODE'&&c.status==='CANDIDATE');assert.equal(nodes.length,state.candidateCount);assert.equal((await call('/api/campus/snapshot')).tables.outdoor_nodes.length,0);mark('unreviewed candidates excluded');
 const selected=[nodes.reduce((a,b)=>a.original_geometry.coordinates[0]<b.original_geometry.coordinates[0]?a:b),nodes.reduce((a,b)=>a.original_geometry.coordinates[0]>b.original_geometry.coordinates[0]?a:b)];
 await call(route+'/generate-edges',{fromCandidateId:selected[0].id,toCandidateId:selected[1].id,geometryMode:'DIRECT'},409);mark('unapproved endpoints blocked');
 for(const c of selected)await call(route+'/review',{candidateId:c.id,decision:'APPROVED',reason:'SYNTHETIC-E2E review only'});
 await call(route+'/review',{candidateId:selected[0].id,decision:'APPROVED'},409);mark('duplicate candidate approval rejected');
 const afterNodes=await call('/api/campus/snapshot');assert.equal(afterNodes.tables.outdoor_nodes.length,2);assert.equal(afterNodes.tables.outdoor_edges.length,0);mark('approval invalidates snapshot');
 const edge=await call(route+'/generate-edges',{fromCandidateId:selected[0].id,toCandidateId:selected[1].id,geometryMode:'DIRECT'});
 assert.equal((await call('/api/campus/snapshot')).tables.outdoor_edges.length,0);await call(route+'/review',{candidateId:edge.candidateId,decision:'APPROVED',reason:'SYNTHETIC-E2E edge'});const approved=await call('/api/campus/snapshot');assert.equal(approved.tables.outdoor_edges.length,1);mark('approved edge only in public graph');
 const graph=await loadGraph(approved),[a,b]=approved.tables.outdoor_nodes.map(n=>'out_'+n.id);const results=findRoutes(graph,a,b,['optimal','fastest','stairs_avoid']);assert.ok(results.every(r=>r.found&&r.path.length===2));mark('all three navigation profiles on live confirmed graph');
 const fresh=await fetch(origin+'/api/campus/snapshot');const etag=fresh.headers.get('ETag');assert.ok(etag);assert.equal((await fetch(origin+'/api/campus/snapshot',{headers:{'If-None-Match':etag}})).status,304);mark('conditional HTTP cache');
 assert.equal((await fetch(origin+'/api/campus/snapshot',{headers:{Origin:'https://example.invalid'}})).status,403);assert.equal((await fetch(origin+'/.git/config')).status,404);assert.equal((await fetch(origin+'/.env')).status,404);assert.equal((await fetch(origin+route+'/review',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);mark('cross-origin, repository files and unconfirmed write blocked');
 const audit=await pool.query(`select count(*)::int as n from campus_flow.audit_events where action='PHASE4_CANDIDATE_REVIEW'`);assert.equal(audit.rows[0].n,3);mark('one preserved audit event per approval');
 // DB round-trip benchmark, identical contents and transaction rollback both paths.
 const campusId='10000000-0000-0000-0000-000000000001',generatorId='21000000-0000-0000-0000-000000000001';
 const fixtures=Array.from({length:512},(_,i)=>({score:.6,featureSet:{scope:'OUTDOOR',index:i},coordinate:[126.998+i*1e-7,37.5585],payload:{scope:'OUTDOOR',kind:'WAYPOINT',index:i},key:`synthetic-${i}`}));
 async function bench(mode){const client=await pool.connect();try{await client.query('BEGIN');const job=await client.query(`insert into campus_flow.processing_jobs(job_type,status,generator_version_id) values('SYNTHETIC_BENCH','QUEUED',$1) returning id`,[generatorId]);const jobId=job.rows[0].id,t=performance.now();if(mode==='old'){for(const c of fixtures)await client.query(`insert into campus_flow.candidates(campus_id,entity_kind,generator_version_id,processing_job_id,candidate_score,feature_set,original_geometry,original_payload) values($1,'NODE',$2,$3,$4,$5::jsonb,st_setsrid(st_makepoint($6,$7),4326),$8::jsonb)`,[campusId,generatorId,jobId,c.score,JSON.stringify(c.featureSet),...c.coordinate,JSON.stringify({...c.payload,candidateKey:c.key})]);}else await insertNodeCandidateBatches(client,{campusId,generatorId,jobId,candidates:fixtures});const ms=performance.now()-t;const {rows}=await client.query(`select candidate_score,feature_set,st_asgeojson(original_geometry)::jsonb as geometry,original_payload,status::text from campus_flow.candidates where processing_job_id=$1 order by (original_payload->>'index')::int`,[jobId]);assert.equal(rows.length,fixtures.length);return {ms,rows};}finally{await client.query('ROLLBACK');client.release();}}
 const times={old:[],new:[]};let canonical;for(let i=0;i<5;i++){for(const mode of i%2?['new','old']:['old','new']){const result=await bench(mode);if(canonical)assert.deepEqual(result.rows,canonical);else canonical=result.rows;times[mode].push(result.ms);}}const median=a=>[...a].sort((x,y)=>x-y)[2];mark('512 DB candidate rows exact, both paths rollback');
 console.log(JSON.stringify({checks:checks.length,fixture:'DISPOSABLE_SYNTHETIC',candidateCount:state.candidateCount,liveRouteProfiles:results.length,dbBatch:{rows:512,queryCountOld:512,queryCountNew:2,times,medianOld:median(times.old),medianNew:median(times.new)}}));
}finally{await pool.end();}
