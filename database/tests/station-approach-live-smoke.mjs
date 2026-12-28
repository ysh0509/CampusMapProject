import assert from 'node:assert/strict';
import {Pool} from 'pg';
import {stageCampusSurvey,stageStationAccessApproach,reviewCampusSurveyCandidate} from '../../server/campus-survey-stage.mjs';
import {loadCampusOutdoorSurvey} from '../../server/campus-outdoor-survey.mjs';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable only');
const p=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME});
try{
 const actor=(await p.query("select id from campus_flow.admin_principals where login_id='synthetic-admin@example.invalid'")).rows[0].id;
 const imp=await stageCampusSurvey(p,actor,true);const before=(await p.query("select count(*)::int n from campus_flow.routing_edges where is_active")).rows[0].n;
 const survey=await loadCampusOutdoorSurvey();const results=[];
 for(const a of survey.stationApproaches){const body={importId:imp.id,approachId:a.id,confirmSourceEvidence:true};
  await assert.rejects(stageStationAccessApproach(p,actor,{...body,confirmSourceEvidence:false},true));
  const r=await stageStationAccessApproach(p,actor,body,true);assert.equal(r.edgeCandidateIds.length,a.edges.length);assert.equal(r.nodeCandidateIds.length,a.nodes.length-1);
  assert.equal((await stageStationAccessApproach(p,actor,body,true)).duplicate,true);
  const rows=(await p.query(`select original_payload p,status::text,st_asgeojson(original_geometry)::jsonb geometry from campus_flow.candidates where processing_job_id=$1 order by entity_kind,id`,[r.jobId])).rows;
  assert.equal(rows.length,r.edgeCandidateIds.length+r.nodeCandidateIds.length);assert.ok(rows.every(x=>x.status==='CANDIDATE'));
  for(const e of a.edges){const row=rows.find(x=>x.p.id===e.id);assert.deepEqual(row.geometry.coordinates,e.coordinates);}
  if(a.stationExitBinding==='EXACT_OSM_SHARED_NODE'){assert.ok(rows.some(x=>x.p.sourceNodeId===a.stationExit.sourceNodeId));const end=rows.find(x=>x.p.id===a.edges.at(-1).id),anchor=(await p.query("select id from campus_flow.candidates where original_payload->>'stationApproachId'=$1 and original_payload->>'sourceNodeId'=$2",[a.sharedApproachId,a.campusAnchorId])).rows;assert.equal(anchor.length,1);assert.equal(end.p.toCandidateId,anchor[0].id);assert.ok(end.p.linkedServiceAreaId);}
  else assert.ok(rows.every(x=>x.p.sourceNodeId!==a.stationExit.sourceNodeId));
  if(a.fieldClosureHold)await assert.rejects(reviewCampusSurveyCandidate(p,actor,{candidateId:r.nodeCandidateIds[0],decision:'APPROVED',confirmObserved:true,reason:'DISPOSABLE test should block'},true),/공사/);
  results.push({id:a.id,nodes:r.nodeCandidateIds.length,edges:r.edgeCandidateIds.length,exitGapM:a.unconnectedExitGapM,closureHold:a.fieldClosureHold});
 }
 assert.equal((await p.query("select count(*)::int n from campus_flow.routing_edges where is_active")).rows[0].n,before);
 console.log(JSON.stringify({scope:'DISPOSABLE',results,publicGraphUnchanged:true}));
}finally{await p.end();}
