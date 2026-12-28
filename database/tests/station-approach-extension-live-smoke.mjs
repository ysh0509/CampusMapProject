import assert from 'node:assert/strict';import {Pool} from 'pg';import {stageStationAccessApproach,reviewCampusSurveyCandidate} from '../../server/campus-survey-stage.mjs';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable only');
const p=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME});
try{const actor=(await p.query("select id from campus_flow.admin_principals where login_id='synthetic-admin@example.invalid'")).rows[0].id,imp=(await p.query('select id from campus_geo.campus_survey_imports order by created_at desc limit 1')).rows[0].id;
 const count=async()=>(await p.query('select count(*)::int n from campus_flow.routing_edges where is_active')).rows[0].n;
 const before=await count(),r=await stageStationAccessApproach(p,actor,{importId:imp,approachId:'CHUNGMURO-8',confirmSourceEvidence:true},true);if(!r.duplicate){assert.equal(r.nodeCandidateIds.length,3);assert.equal(r.edgeCandidateIds.length,3);assert.equal(r.unconnectedExitGapM,0);assert.equal(r.stationExitBinding,'EXACT_OSM_SHARED_NODE');}
 const rows=(await p.query("select id,original_payload p,status::text from campus_flow.candidates where processing_job_id=$1",[r.jobId??r.job_id])).rows;assert.equal(rows.length,6);
 const anchor=(await p.query("select id from campus_flow.candidates where original_payload->>'stationApproachId'='CHUNGMURO-1' and original_payload->>'sourceNodeId'='7166211471'")).rows;assert.equal(anchor.length,1);
 assert.equal(rows.find(x=>x.p.id==='CHUNGMURO-8-2').p.toCandidateId,anchor[0].id);assert.ok(rows.every(x=>x.status==='CANDIDATE'));assert.equal(await count(),before);
 assert.equal((await stageStationAccessApproach(p,actor,{importId:imp,approachId:'CHUNGMURO-8',confirmSourceEvidence:true},true)).duplicate,true);
 assert.equal((await stageStationAccessApproach(p,actor,{importId:imp,approachId:'CHUNGMURO-1',confirmSourceEvidence:true},true)).duplicate,true);
 // Only after the staging invariants: simulate explicit field review in the
 // disposable database to exercise the cross-scope shared endpoint.
 const nodeRows=[...rows.filter(x=>x.p.sourceNodeId),{id:anchor[0].id}];
 for(const n of nodeRows)await reviewCampusSurveyCandidate(p,actor,{candidateId:n.id,decision:'APPROVED',confirmObserved:true,reason:'DISPOSABLE shared-scope review'},true);
 for(const e of rows.filter(x=>x.p.coordinates))await reviewCampusSurveyCandidate(p,actor,{candidateId:e.id,decision:'APPROVED',confirmObserved:true,direction:'BIDIRECTIONAL',reason:'DISPOSABLE shared-scope review'},true);
 assert.equal(await count(),before+3);
 console.log(JSON.stringify({exactSharedStationExit:true,addedNodes:3,addedEdges:3,sharedSuffixReused:true,baseImportIdempotent:true,publicGraphUnchangedAtStage:true,disposableLinkedScopePromotion:true}));
}finally{await p.end();}
