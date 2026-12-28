import assert from 'node:assert/strict';import {Pool} from 'pg';import {stageCampusSurvey,listCampusSurveyCandidates} from '../../server/campus-survey-stage.mjs';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Explicit disposable DB required');
const pool=new Pool({host:'127.0.0.1',port:55432,database:process.env.LOCAL_DB_NAME,user:'campus_flow'}),actor='10000000-0000-0000-0000-000000000099';
try{
 const before=(await pool.query('select count(*)::int n from campus_flow.routing_nodes where is_active')).rows[0].n;
 const start=performance.now(),a=await stageCampusSurvey(pool,actor,false),elapsed=performance.now()-start;
 const b=await stageCampusSurvey(pool,actor,false);assert.equal(a.id,b.id);assert.ok(b.duplicate);
 const state=await listCampusSurveyCandidates(pool);assert.equal(state.candidates.filter(x=>x.entity_kind==='NODE').length,a.node_count);assert.equal(state.candidates.filter(x=>x.entity_kind==='EDGE').length,a.edge_count);assert.equal(state.pois.length,a.poi_count);assert.equal(state.footprints.length,a.footprint_count);assert.equal(a.footprint_count,31);assert.ok(state.candidates.every(v=>v.status==='CANDIDATE'));
 assert.equal((await pool.query('select count(*)::int n from campus_flow.routing_nodes where is_active')).rows[0].n,before);
 const exact=(await pool.query('select count(*) filter(where official_source_path_id is not null)::int n,count(*)::int total from campus_geo.path_origins where job_id=$1',[a.job_id])).rows[0];assert.equal(exact.n,exact.total);assert.equal(exact.total,a.edge_count);
 const stairs=state.candidates.filter(x=>x.entity_kind==='EDGE'&&x.original_payload.kind==='STAIRS').length;
 assert.ok(stairs>0);assert.equal((await pool.query('select administrative_level from campus_flow.service_areas where id=$1',[a.service_area_id])).rows[0].administrative_level,'CAMPUS_NAVIGATION_SCOPE');
 console.log(JSON.stringify({nodeCount:a.node_count,edgeCount:a.edge_count,poiCount:a.poi_count,footprints:a.footprint_count,stairs,exactSourcePaths:exact.total,writeMs:elapsed,publicActivation:false,duplicate:true}));
}finally{await pool.end();}
