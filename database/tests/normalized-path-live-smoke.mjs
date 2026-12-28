import assert from 'node:assert/strict';
import {Pool} from 'pg';
import {insertNormalizedNodeCandidates,hydrateCandidateRows,evidenceHash,stagePathOrigins} from '../../server/outdoor-path-evidence.mjs';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Explicit disposable DB required');
const pool=new Pool({host:'127.0.0.1',port:55432,database:process.env.LOCAL_DB_NAME,user:'campus_flow'});
const c=await pool.connect();
try{
 await c.query('begin');
 const campus=(await c.query('select id from campus_flow.campuses order by id limit 1')).rows[0].id;
 const gen=(await c.query('select id from campus_flow.generator_versions order by id limit 1')).rows[0].id;
 const job=(await c.query("insert into campus_flow.processing_jobs(job_type,generator_version_id) values('SYNTHETIC_PATH_NORMALIZATION',$1) returning id",[gen])).rows[0].id;
 const coordinates=Array.from({length:512},(_,i)=>[126.998+i*.000001,37.558+i*.0000001]);
 const raw=[{id:'SYNTHETIC_PATH',coordinates}];
 const candidates=coordinates.map((coordinate,i)=>({key:'N'+i,coordinate,score:.9,featureSet:{scope:'OUTDOOR'},payload:{scope:'OUTDOOR',kind:'WAYPOINT',coordinate,pathRefs:[{pathId:raw[0].id,sourceIndex:i}],sourcePaths:raw}}));
 const other=(await c.query("insert into campus_flow.campuses(code,name) values('SYNTH_OTHER','Synthetic other') returning id")).rows[0].id;
 const otherSource=(await c.query("insert into campus_flow.map_sources(campus_id,provider,source_version) values($1,'SYNTH','1') returning id",[other])).rows[0].id;
 const geom=JSON.stringify({type:'LineString',coordinates});
 await c.query("insert into campus_flow.map_source_paths(map_source_id,external_id,path_kind,path_geometry) values($1,$2,'footway',st_setsrid(st_geomfromgeojson($3),4326))",[otherSource,raw[0].id,geom]);
 const start=performance.now();const out=await insertNormalizedNodeCandidates(c,{campusId:campus,generatorId:gen,jobId:job,rawPaths:raw,candidates});const writeMs=performance.now()-start;
 assert.equal(out.candidateIds.length,512);assert.equal(out.originCount,1);assert.equal(out.derivedCount,1);
 const wrongScope=(await c.query('select official_source_path_id from campus_geo.path_origins where job_id=$1',[job])).rows[0].official_source_path_id;
 assert.equal(wrongScope,null);
 const correctSource=(await c.query("insert into campus_flow.map_sources(campus_id,provider,source_version) values($1,'SYNTH','1') returning id",[campus])).rows[0].id;
 const correctPath=(await c.query("insert into campus_flow.map_source_paths(map_source_id,external_id,path_kind,path_geometry) values($1,$2,'footway',st_setsrid(st_geomfromgeojson($3),4326)) returning id",[correctSource,raw[0].id,geom])).rows[0].id;
 const job2=(await c.query("insert into campus_flow.processing_jobs(job_type,generator_version_id) values('SYNTHETIC_SCOPE',$1) returning id",[gen])).rows[0].id;
 await stagePathOrigins(c,job2,raw,campus);
 assert.equal((await c.query('select official_source_path_id from campus_geo.path_origins where job_id=$1',[job2])).rows[0].official_source_path_id,correctPath);
 const rows=(await c.query('select id,original_payload,final_payload from campus_flow.candidates where processing_job_id=$1 order by id',[job])).rows;
 const a=performance.now();const restored=await hydrateCandidateRows(c,rows);const hydrationMs=performance.now()-a;
 assert.equal(restored.length,512);
 const byKey=new Map(candidates.map(v=>[v.key,v]));
 for(const row of restored){const {sourcePathManifest,...payload}=row.original_payload;const original=byKey.get(payload.candidateKey);assert.deepEqual(payload,{...original.payload,candidateKey:original.key});assert.equal(evidenceHash(payload),evidenceHash({...original.payload,candidateKey:original.key}));}
 const compact=rows.reduce((acc,r)=>acc+Buffer.byteLength(JSON.stringify(r.original_payload)),0);
 const old=candidates.reduce((acc,r)=>acc+Buffer.byteLength(JSON.stringify({...r.payload,candidateKey:r.key})),0);
 const structure=(await c.query(`select
 (select sum(pg_column_size(o)) from campus_geo.path_origins o where job_id=$1)::int origin_bytes,
 (select sum(pg_column_size(d)) from campus_geo.path_derivations d join campus_geo.path_origins o on o.id=d.origin_id where o.job_id=$1)::int derivation_bytes,
 (select sum(pg_column_size(s)) from campus_geo.candidate_path_sources s join campus_flow.candidates v on v.id=s.candidate_id where v.processing_job_id=$1)::int source_ref_bytes,
 (select sum(pg_column_size(r)) from campus_geo.candidate_path_refs r join campus_flow.candidates v on v.id=r.candidate_id where v.processing_job_id=$1)::int vertex_ref_bytes`,[job])).rows[0];
 const normalized=compact+Object.values(structure).reduce((a,b)=>a+b,0);
 await c.query('savepoint mutation');await assert.rejects(c.query("update campus_flow.candidates set original_payload='{}' where id=$1",[rows[0].id]),/immutable/i);await c.query('rollback to mutation');
 await c.query('rollback');
 console.log(JSON.stringify({checks:512,originCount:out.originCount,derivationCount:out.derivedCount,oldLogicalBytes:old,normalizedEstimateBytes:normalized,compactLogicalBytes:compact,structuralRowBytes:structure,reductionPct:100*(1-normalized/old),writeMs,hydrationMs,immutable:true,campusScope:true,scope:'Logical JSON bytes plus normalized row size; excludes indexes, WAL and TOAST overhead.'}));
}catch(e){await c.query('rollback').catch(()=>{});throw e;}finally{c.release();await pool.end();}
