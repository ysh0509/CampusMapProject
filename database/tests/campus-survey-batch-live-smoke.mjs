import assert from 'node:assert/strict';import {Pool} from 'pg';import {stageCampusSurvey,listCampusSurveyCandidates,reviewCampusSurveyBatch} from '../../server/campus-survey-stage.mjs';import {constructionZoneCommand} from '../../server/construction-zone-review.mjs';import {makeSnapshotReader} from '../../server/campus-public-data.mjs';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Explicit disposable DB required');
const pool=new Pool({host:'127.0.0.1',port:55432,database:process.env.LOCAL_DB_NAME,user:'campus_flow'}),actor='10000000-0000-0000-0000-000000000099',reason='DISPOSABLE SYNTHETIC BATCH REVIEW; not field approval';
const get=()=>listCampusSurveyCandidates(pool);
try{
 await stageCampusSurvey(pool,actor,false);const state=await get(),groups=new Map();
 for(const e of state.candidates.filter(c=>c.entity_kind==='EDGE'&&c.original_payload.lengthM>=8)){const key=e.original_payload.sourceWayId;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(e);}
 const group=[...groups.values()].find(g=>g.length>=3).slice(0,3),other=[...groups.values()].find(g=>g[0].original_payload.sourceWayId!==group[0].original_payload.sourceWayId)[0];
 const ids=group.map(e=>e.id),nodes=[...new Set(group.flatMap(e=>[e.original_payload.fromCandidateId,e.original_payload.toCandidateId]))],all=[...ids,...nodes];
 const base={importId:state.import.id,candidateIds:ids,direction:'BIDIRECTIONAL',gradePolicy:'BEST_AVAILABLE_ESTIMATE',reason,confirmObserved:true,confirmEndpoints:true};
 const batch=v=>reviewCampusSurveyBatch(pool,actor,{...base,...v},false);
 await assert.rejects(batch({confirmObserved:false}),/확인/);
 await assert.rejects(batch({candidateIds:[ids[0],other.id]}),/같은 OSM/);
 await assert.rejects(batch({confirmEndpoints:false}),/끝점/);
 const e=group.slice().sort((a,b)=>a.id.localeCompare(b.id)).at(-1),[a,b]=e.original_payload.coordinates,x=(a[0]+b[0])/2,y=(a[1]+b[1])/2,d=.000003;
 const z=await constructionZoneCommand(pool,actor,{action:'create_zone',name:'Synthetic batch rollback closure',rings:[[[x-d,y-d],[x+d,y-d],[x+d,y+d],[x-d,y+d],[x-d,y-d]]],reason,confirmObserved:true},false);
 await assert.rejects(batch({}),/끝점 또는 캠퍼스 경계|노드가 승인/);
 const afterFail=await get();assert.ok(afterFail.candidates.filter(c=>all.includes(c.id)).every(c=>c.status==='CANDIDATE'&&!c.promoted_node_id&&!c.promoted_edge_id));
 const auditCount=(await pool.query("select count(*)::int n from campus_flow.audit_events where action='LOCAL_CAMPUS_SURVEY_APPROVE' and target_id=any($1::text[])",[all])).rows[0].n;assert.equal(auditCount,0);
 await constructionZoneCommand(pool,actor,{action:'review_zone',zoneId:z.zone_id,state:'OPEN',reason,confirmObserved:true},false);
 const result=await batch({});assert.equal(result.edgeResults.length,group.length);assert.equal(result.nodeResults.length,nodes.length);
 const publicData=JSON.parse((await makeSnapshotReader(pool).read()).body).tables;
 const active=publicData.outdoor_edges.filter(e=>result.edgeResults.some(r=>r.promotedId===e.id));assert.equal(active.length,group.length);assert.ok(active.every(e=>e.accessibility_status==='UNKNOWN'));
 const after=await get();assert.ok(after.candidates.filter(c=>all.includes(c.id)).every(c=>c.status==='APPROVED'));
 await assert.rejects(batch({}),/검토 대기/);
 const audits=(await pool.query("select count(*)::int n from campus_flow.audit_events where action='LOCAL_CAMPUS_SURVEY_APPROVE' and target_id=any($1::text[])",[all])).rows[0].n;assert.equal(audits,all.length);
 console.log(JSON.stringify({scope:'DISPOSABLE',approvedNodes:nodes.length,approvedEdges:group.length,failedBatchRolledBack:true,mixedWayDenied:true,endpointAttestationRequired:true,duplicateDenied:true,perCandidateAudit:audits,accessibilityUnknown:true}));
}finally{await pool.end();}
