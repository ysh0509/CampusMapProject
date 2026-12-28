import assert from 'node:assert/strict';
import {readFile,writeFile,unlink} from 'node:fs/promises';
import {Pool} from 'pg';
import {stageCampusSurvey,listCampusSurveyCandidates,reviewCampusSurveyCandidate} from '../../server/campus-survey-stage.mjs';
import {makeSnapshotReader} from '../../server/campus-public-data.mjs';
import {buildRoutingGraph} from '../../js/campus/graph_manager.js';
import {findRoute} from '../../js/campus/pathfinder.js';
import {buildIndexedRoutingWorkerGraph,findIndexedRoute} from '../../js/campus/indexed-routing.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Explicit disposable DB required');
const pool=new Pool({host:'127.0.0.1',port:55432,database:process.env.LOCAL_DB_NAME,user:'campus_flow'});
const actor='10000000-0000-0000-0000-000000000099',reason='DISPOSABLE SYNTHETIC DEM ONLY; no actual field approval';
const fixture=new URL('../seed/dgu-seoul-native-dem-evidence.json',import.meta.url),source=JSON.parse(await readFile(new URL('../seed/dgu-seoul-campus-outdoor-osm-evidence.json',import.meta.url),'utf8'));
const s=source.ways.flatMap(w=>w.segments).find(e=>e.scope==='INSIDE'&&e.lengthM>=20&&e.lengthM<40);
assert.ok(s);
const data={schemaVersion:'DGU-NATIVE-DEM-EVIDENCE-V1',source:{url:'synthetic.invalid',license:'synthetic fixture',terrainType:'DTM',verticalDatum:'SYNTHETIC_ONLY',method:'NEAREST_NATIVE_RASTER_CELL',tiles:[]},nodes:[s.fromNode,s.toNode].map((id,i)=>{const n=source.nodes.find(v=>String(v.id)===String(id));return {osmNodeId:String(id),lat:n.lat,lon:n.lon,nativeDemElevationM:50+i*2,nativePixelSpacingM:5,gradeEligibility:'DTM_CANDIDATE_ONLY'};})};
const review=(candidateId,options={})=>reviewCampusSurveyCandidate(pool,actor,{candidateId,decision:'APPROVED',confirmObserved:true,reason,...options},false);
let created=false;
try{
 await writeFile(fixture,JSON.stringify(data),{flag:'wx'});created=true;
 await stageCampusSurvey(pool,actor,false);const state=await listCampusSurveyCandidates(pool);
 const e=state.candidates.find(c=>c.entity_kind==='EDGE'&&c.original_payload.nativeDemGradeRatio!=null);assert.ok(e);
 const missing=state.candidates.find(c=>c.entity_kind==='EDGE'&&c.original_payload.nativeDemGradeRatio==null);
 for(const id of [e.original_payload.fromCandidateId,e.original_payload.toCandidateId])await review(id,{elevationStatus:'UNKNOWN',accessibilityStatus:'UNKNOWN'});
 const approved=await review(e.id,{direction:'REVERSE',gradeStatus:'NATIVE_DEM_ESTIMATE',accessibilityStatus:'UNKNOWN'});
 const row=(await pool.query('select from_node_id,to_node_id,slope_ratio,grade_quality from campus_flow.routing_edges where id=$1',[approved.promotedId])).rows[0];
 assert.equal(row.grade_quality,'NATIVE_DEM_ESTIMATE');assert.equal(row.slope_ratio,-e.original_payload.nativeDemGradeRatio);
 const snapshot=JSON.parse((await makeSnapshotReader(pool).read()).body),graph=buildRoutingGraph(snapshot.tables),a='out_'+row.from_node_id,b='out_'+row.to_node_id;
 const normal=findRoute(graph,a,b,'optimal');assert.ok(normal.found);assert.equal(normal.gradeSummary.estimatedSegments,1);
 const packed=findIndexedRoute(buildIndexedRoutingWorkerGraph(graph),a,b,'optimal');assert.deepEqual(packed.gradeSummary,normal.gradeSummary);
 for(const id of [missing.original_payload.fromCandidateId,missing.original_payload.toCandidateId]){if(![e.original_payload.fromCandidateId,e.original_payload.toCandidateId].includes(id))await review(id,{elevationStatus:'UNKNOWN',accessibilityStatus:'UNKNOWN'});}
 await assert.rejects(review(missing.id,{direction:'BIDIRECTIONAL',gradeStatus:'NATIVE_DEM_ESTIMATE',accessibilityStatus:'UNKNOWN'}),/원본 DEM/);
 console.log(JSON.stringify({syntheticOnly:true,reviewedNativeEstimate:true,reverseSlope:row.slope_ratio,estimatedSegments:normal.gradeSummary.estimatedSegments,packedParity:true,unknownEstimateDenied:true}));
}finally{if(created)await unlink(fixture);await pool.end();}
