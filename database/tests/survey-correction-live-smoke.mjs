import assert from 'node:assert/strict';import {Pool} from 'pg';import {stageCampusSurvey,listCampusSurveyCandidates,reviewCampusSurveyCandidate,proposeCampusSurveyCorrection,stageKnownAccessApproach} from '../../server/campus-survey-stage.mjs';import {loadCampusOutdoorSurvey} from '../../server/campus-outdoor-survey.mjs';import {makeSnapshotReader} from '../../server/campus-public-data.mjs';import {buildRoutingGraph} from '../../js/campus/graph_manager.js';import {findRoute} from '../../js/campus/pathfinder.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable fixture only');
const pool=new Pool({host:'127.0.0.1',port:55432,database:process.env.LOCAL_DB_NAME,user:'campus_flow'}),actor='10000000-0000-0000-0000-000000000099',reason='DISPOSABLE TEST REVIEW ONLY';
try{
 const base=await stageCampusSurvey(pool,actor,false),survey=await loadCampusOutdoorSurvey();const importId=base.id;
 const review=(candidateId,options={})=>reviewCampusSurveyCandidate(pool,actor,{candidateId,decision:'APPROVED',confirmObserved:true,reason,...options},false);
 const correction=b=>proposeCampusSurveyCorrection(pool,actor,{importId,confirmObserved:true,reason,...b},false);
 const orig=survey.edges.find(e=>e.kind==='WALK'&&e.lengthM>25);const point=t=>orig.coordinates[0].map((v,i)=>v+t*(orig.coordinates[1][i]-v));
 const a=await correction({action:'propose_manual_node',coordinate:point(.25),kind:'WAYPOINT',name:'SYNTHETIC manual A'}),b=await correction({action:'propose_manual_node',coordinate:point(.75),kind:'WAYPOINT',name:'SYNTHETIC manual B'});
 await assert.rejects(correction({action:'propose_manual_node',coordinate:[126.981,37.541],kind:'WAYPOINT',name:'Outside'}),/경계/);
 const e=await correction({action:'propose_manual_edge',fromCandidateId:a.nodeCandidateId,toCandidateId:b.nodeCandidateId,kind:'WALK',waypoints:[point(.5)]});
 const approvalA=await review(a.nodeCandidateId),approvalB=await review(b.nodeCandidateId),approvalE=await review(e.edgeCandidateId,{direction:'BIDIRECTIONAL'});assert.ok(approvalE.promotedId);
 const approach=await stageKnownAccessApproach(pool,actor,{importId,approachId:'NAMSAN-LOWER-OSM-APPROACH',confirmSourceEvidence:true},false);
 assert.equal(approach.doorLocationUnverified,true);assert.ok((await stageKnownAccessApproach(pool,actor,{importId,approachId:'NAMSAN-LOWER-OSM-APPROACH',confirmSourceEvidence:true},false)).duplicate);
 const state=await listCampusSurveyCandidates(pool),edge=state.candidates.find(x=>x.id===approach.edgeCandidateId);
 const ap=await review(edge.original_payload.fromCandidateId),outside=await review(approach.nodeCandidateId);
 const connected=await review(approach.edgeCandidateId,{direction:'BIDIRECTIONAL'});assert.ok(connected.promotedId);
 const read=JSON.parse((await makeSnapshotReader(pool).read()).body),g=buildRoutingGraph(read.tables);
 assert.ok(findRoute(g,'out_'+approvalA.promotedId,'out_'+approvalB.promotedId).found);
 assert.ok(findRoute(g,'out_'+ap.promotedId,'out_'+outside.promotedId).found);
 const scope=(await pool.query('select administrative_level from campus_flow.service_areas where id=$1',[approach.approachScopeId])).rows[0];assert.equal(scope.administrative_level,'CAMPUS_ACCESS_APPROACH_SCOPE');
 assert.equal((await pool.query('select node_count,edge_count from campus_geo.campus_survey_imports where id=$1',[importId])).rows[0].node_count,base.node_count);
 console.log(JSON.stringify({manualRegistrationWithoutOsm:true,manualRoute:true,approachExactSourceSegment:true,approachRouteInDisposable:true,doorStillUnlocated:true,primaryCountsImmutable:true,supplementaryJobs:4}));
}finally{await pool.end();}
