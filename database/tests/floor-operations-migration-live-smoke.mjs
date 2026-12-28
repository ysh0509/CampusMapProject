import assert from 'node:assert/strict';import {Pool} from 'pg';import {readFile} from 'node:fs/promises';import {buildRoutingGraph} from '../../js/campus/graph_manager.js';import {findRoute} from '../../js/campus/pathfinder.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable only');
const pool=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME}),root='http://127.0.0.1:4174',api='/api/local/indoor',op='/api/local/operations',reason='DISPOSABLE SYNTHETIC operating target correspondence';let cookie;
async function call(url,body,expected=200){const r=await fetch(root+url,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Local-Validation':'true'})},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();assert.equal(r.status,expected,JSON.stringify(j));return {j,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
const indoor=(b,c)=>call(api,b,c).then(r=>r.j),ops=(b,c)=>call(op,b,c).then(r=>r.j),publicTables=()=>call('/api/campus/snapshot').then(r=>r.j.tables),base64=async p=>(await readFile(p)).toString('base64');
try{
 cookie=(await call('/api/campus/auth/login',{email:'synthetic-admin@example.invalid',password:'synthetic-local-only-2026'})).cookie;
 const s=await indoor(),building=s.buildings.find(b=>b.code==='DGU-SEOUL-B021'),floor=await indoor({action:'create_floor',buildingId:building.id,floorKey:'OPSMIG',label:'DISPOSABLE OPERATIONS MIGRATION'});
 const first=await indoor({action:'upload_and_analyze',floorId:floor.id,base64:await base64(process.env.CAMPUS_MIGRATION_PNG1),confirmDuplicateSource:true});assert.equal(first.analysis.status,'REVIEW_REQUIRED');
 await indoor({action:'review_redraw',reconstructionId:first.analysis.id,decision:'APPROVED',reason});const scale={a:[0,0],b:[10,0],metres:1};await indoor({action:'approve_scale',planId:first.plan.id,...scale});
 async function approve(c){return(await indoor({action:'review',candidateId:c.id,decision:'APPROVED',reason})).promotedId;}
 const cands=(await indoor()).candidates.filter(c=>c.original_payload.reconstructionId===first.analysis.id),oldNodes=[],oldEdges=[];
 for(const c of cands.filter(c=>c.entity_kind==='NODE'))oldNodes.push({id:await approve(c),key:c.original_payload.localKey});
 for(const c of cands.filter(c=>c.entity_kind==='EDGE'))oldEdges.push({id:await approve(c),key:c.original_payload.localKey});
 const a=oldNodes.find(x=>x.key==='n1').id,b=oldNodes.find(x=>x.key==='n2').id,edge=oldEdges[0].id;
 const hw=await ops({action:'save_hardware',hardwareKey:'SYN-OPS-MIG-HW',address:'127.0.0.1',targetNodeId:a,active:true}),inactive=await ops({action:'save_hardware',hardwareKey:'SYN-OPS-MIG-INACTIVE',targetNodeId:b,active:false});
 const nodeCamera=await ops({action:'save_camera',cameraKey:'SYN-OPS-MIG-NODE',name:'DISPOSABLE node camera',hardwareId:hw.id,roi:[[1,1],[2,2]],active:false});
 const edgeCamera=await ops({action:'save_camera',cameraKey:'SYN-OPS-MIG-EDGE',name:'DISPOSABLE edge camera',hardwareId:hw.id,roi:[[3,3],[4,4]],active:true});
 await ops({action:'map_camera',cameraId:nodeCamera.id,targetKind:'node',targetId:a});await ops({action:'map_camera',cameraId:edgeCamera.id,targetKind:'edge',targetId:edge});
 await ops({action:'save_control',cameraId:edgeCamera.id,mode:'MANUAL',targetAngle:45,manualBuzzer:true});
 const log=await ops({action:'append_log',hardwareId:hw.id,eventKey:'SYN-OPS-MIG-LOG',observedAt:new Date().toISOString(),level:'INFO',category:'DISPOSABLE',message:'No real transport'});
 const oldEvent=await ops({action:'append_occupancy',cameraId:edgeCamera.id,eventKey:'SYN-OPS-MIG-OCC',observedAt:new Date().toISOString(),peopleCount:7,occupancyRatio:.7});
 const oldCong=await ops({action:'review_congestion',eventId:oldEvent.id,reason});
 await ops({action:'review_restriction',edgeId:edge,restriction:'CLOSED',minutes:10,reason});
 assert.equal(findRoute(buildRoutingGraph(await publicTables()),'in_'+a,'in_'+b).found,false);
 const draft=await indoor({action:'upload_draft_and_analyze',floorId:floor.id,base64:await base64(process.env.CAMPUS_MIGRATION_PNG2),confirmDuplicateSource:true});await indoor({action:'review_redraw',reconstructionId:draft.analysis.id,decision:'APPROVED',reason});
 const rid=draft.plan.replacement.id,preview=async()=>(await call('/api/local/indoor/replacement-preview/'+rid)).j;
 const p=await preview();assert.deepEqual(p.blockers,[]);assert.equal(p.operations.hardware.length,2);assert.equal(p.operations.cameras.length,2);assert.equal(p.operations.restrictions.length,1);assert.equal(p.operations.congestion.length,1);
 const nodeMappings=oldNodes.map(n=>({oldId:n.id,candidateId:p.draftNodes.find(c=>c.original_payload.localKey===n.key).id})),edgeMappings=oldEdges.map(e=>({oldId:e.id,candidateId:p.draftEdges.find(c=>c.original_payload.localKey===e.key).id}));
 const bind=o=>({hardware:o.hardware.map(x=>({id:x.id,confirmPhysical:true})),cameras:o.cameras.map(x=>({camera_id:x.camera_id,confirmPhysical:true})),restrictions:o.restrictions.map(x=>({id:x.id,confirmPreserve:true})),congestion:o.congestion.map(x=>({id:x.id,confirmFreshObservation:true}))});
 const body={action:'activate_mapped_replacement',replacementId:rid,graphToken:p.graphToken,nodeMappings,edgeMappings,scale,operationsMappings:bind(p.operations),confirmOperationalMappings:true,confirmObserved:true,confirmMapping:true,confirmMeasuredScale:true,reason};
 await indoor({...body,confirmOperationalMappings:false},400);await indoor({...body,operationsMappings:{...body.operationsMappings,hardware:[]}},400);
 await pool.query("insert into campus_flow.route_edge_state(edge_id,restriction_status) values($1,'OPEN')",[edge]);
 const legacy=await preview();assert.ok(legacy.blockers.some(x=>x.key==='legacy_route_state'));await indoor({...body,graphToken:legacy.graphToken},409);
 await pool.query("delete from campus_flow.route_edge_state where edge_id=$1",[edge]);
 const actor=(await pool.query("select id from campus_flow.admin_principals where login_id='synthetic-admin@example.invalid'")).rows[0].id;
 // Preserve absolute scheduled times, and retain an expired latest started
 // row as a supersession marker so a lower-ID scheduled row cannot revive.
 const future1=(await pool.query(`insert into campus_ops.route_reviews(edge_id,review_kind,restriction,value,effective_from,effective_until,reviewer_id,reason) values($1,'RESTRICTION','OPEN',0,now()+interval '2 minutes',now()+interval '7 minutes',$2,'DISPOSABLE scheduled open') returning id`,[edge,actor])).rows[0];
 const expired=(await pool.query(`insert into campus_ops.route_reviews(edge_id,review_kind,restriction,value,effective_from,effective_until,reviewer_id,reason) values($1,'RESTRICTION','OPEN',0,now()-interval '2 minutes',now()-interval '1 minute',$2,'DISPOSABLE expired newer review') returning id`,[edge,actor])).rows[0];
 const marker=await preview();assert.deepEqual(marker.blockers,[]);assert.equal(marker.operations.restrictions.find(x=>x.id===expired.id).windowStatus,'SUPERSESSION_MARKER');assert.equal(marker.operations.restrictions.find(x=>x.id===future1.id).windowStatus,'SCHEDULED');await indoor(body,409);
 // Future congestion is not transported to a new edge or assumed current.
 await pool.query(`insert into campus_ops.route_reviews(edge_id,review_kind,occupancy_event_id,value,effective_from,effective_until,reviewer_id,reason) values($1,'CONGESTION',$2,.7,now()+interval '0.5 seconds',now()+interval '0.8 seconds',$3,'DISPOSABLE future congestion')`,[edge,oldEvent.id,actor]);
 const futureCong=await preview();assert.ok(futureCong.blockers.some(x=>x.key==='future_route_reviews'));await indoor({...body,graphToken:futureCong.graphToken},409);await new Promise(r=>setTimeout(r,850));
 // New current closure supersedes the older future OPEN row. A later
 // scheduled RESTRICTED row must take precedence when its own window begins.
 await ops({action:'review_restriction',edgeId:edge,restriction:'CLOSED',minutes:10,reason});
 const future2=(await pool.query(`insert into campus_ops.route_reviews(edge_id,review_kind,restriction,value,effective_from,effective_until,reviewer_id,reason) values($1,'RESTRICTION','RESTRICTED',.4,now()+interval '3 minutes',now()+interval '5 minutes',$2,'DISPOSABLE future restriction') returning id`,[edge,actor])).rows[0];
 // A fresh observation can re-establish the current congestion state.
 const activeEvent=await ops({action:'append_occupancy',cameraId:edgeCamera.id,eventKey:'SYN-OPS-MIG-OCC-2',observedAt:new Date().toISOString(),peopleCount:6,occupancyRatio:.6});
 await ops({action:'review_congestion',eventId:activeEvent.id,reason});
 const current=await preview();assert.deepEqual(current.blockers,[]);assert.notEqual(current.graphToken,p.graphToken);await indoor(body,409);
 assert.equal(current.operations.restrictions.length,3);
 const oldRestriction=current.operations.restrictions.find(x=>x.windowStatus==='CURRENT'),before=await publicTables(),beforeOps=await ops();
 // Deliberately supply restriction confirmations in reverse order. Server
 // ordering, not request array order, must determine the new review IDs.
 const fresh={...body,graphToken:current.graphToken,operationsMappings:bind(current.operations)};fresh.operationsMappings.restrictions.reverse();
 // Failure after graph, device, and camera remaps must roll all of them back.
 await pool.query(`create function campus_ops.synthetic_ops_abort() returns trigger language plpgsql as $$begin if new.review_kind='RESTRICTION' then raise exception 'DISPOSABLE LATE OPERATION FAILURE';end if;return new;end$$;create trigger synthetic_ops_abort before insert on campus_ops.route_reviews for each row execute function campus_ops.synthetic_ops_abort()`);
 try{await indoor(fresh,500);}finally{await pool.query('drop trigger synthetic_ops_abort on campus_ops.route_reviews;drop function campus_ops.synthetic_ops_abort()');}
 assert.deepEqual(await publicTables(),before);assert.deepEqual((await ops()).mappings,beforeOps.mappings);assert.equal((await preview()).graphToken,current.graphToken);
 const r=await indoor(fresh);assert.equal(r.state,'ACTIVATED');const map=new Map(r.mapped.nodeMappings.map(n=>[n.oldId,n.newId])),newEdge=r.mapped.edgeMappings[0].newId,m=r.mapped.operationsMappings;
 assert.equal(m.hardware.length,2);assert.equal(m.cameras.length,2);assert.equal(m.restrictions.length,3);assert.equal(m.congestion.length,1);
 const newOps=await ops();assert.equal(newOps.hardware.find(x=>x.id===hw.id).target_node_id,map.get(a));assert.equal(newOps.hardware.find(x=>x.id===inactive.id).target_node_id,map.get(b));assert.equal(newOps.hardware.find(x=>x.id===inactive.id).is_active,false);
 assert.equal(newOps.mappings.find(x=>x.camera_id===edgeCamera.id).target_edge_id,newEdge);assert.equal(newOps.mappings.find(x=>x.camera_id===nodeCamera.id).target_node_id,map.get(a));
 assert.deepEqual(newOps.controls.find(x=>x.camera_id===edgeCamera.id),beforeOps.controls.find(x=>x.camera_id===edgeCamera.id));assert.ok(newOps.logs.some(x=>x.id===log.id));assert.equal(newOps.occupancy.find(x=>x.id===oldEvent.id).target_edge_id,edge);
 const newRestriction=newOps.routeReviews.find(x=>x.edge_id===newEdge&&x.review_kind==='RESTRICTION');assert.equal(newRestriction.restriction,'CLOSED');assert.equal(newRestriction.effective_from,new Date(oldRestriction.effective_from).toISOString());assert.equal(newRestriction.effective_until,new Date(oldRestriction.effective_until).toISOString());
 // Compare original and new DB values with full microsecond precision and
 // actual view semantics projected at controlled points in time.
 for(const mr of m.restrictions){const same=(await pool.query(`select a.restriction=b.restriction and a.value=b.value and a.effective_from=b.effective_from and a.effective_until=b.effective_until same from campus_ops.route_reviews a,campus_ops.route_reviews b where a.id=$1 and b.id=$2`,[mr.oldReviewId,mr.newReviewId])).rows[0];assert.equal(same.same,true);}
 const projections=[];for(const seconds of [0,150,210,330,610]){const out=(await pool.query(`with t as(select now()+($3::int*interval '1 second') as observed_time), latest as(select distinct on(edge_id) edge_id,restriction,value,effective_until from campus_ops.route_reviews,t where edge_id in($1,$2) and review_kind='RESTRICTION' and effective_from<=t.observed_time order by edge_id,id desc) select edge_id,restriction,value from latest,t where effective_until>t.observed_time order by edge_id`,[edge,newEdge,seconds])).rows;assert.ok(out.length===0||out.length===2);if(out.length){assert.equal(out[0].restriction,out[1].restriction);assert.equal(out[0].value,out[1].value);}projections.push(out[0]?.restriction??'NONE');}assert.deepEqual(projections,['CLOSED','CLOSED','RESTRICTED','NONE','NONE']);
 assert.equal(newOps.routeReviews.some(x=>x.edge_id===newEdge&&x.review_kind==='CONGESTION'),false);
 assert.equal(findRoute(buildRoutingGraph(await publicTables()),'in_'+map.get(a),'in_'+map.get(b)).found,false);
 await ops({action:'review_congestion',eventId:oldEvent.id,reason},409);
 await ops({action:'append_occupancy',cameraId:edgeCamera.id,eventKey:'SYN-OPS-MIG-OCC',observedAt:new Date().toISOString(),peopleCount:7,occupancyRatio:.7},409);
 const newEvent=await ops({action:'append_occupancy',cameraId:edgeCamera.id,eventKey:'SYN-OPS-MIG-NEW-OCC',observedAt:new Date().toISOString(),peopleCount:3,occupancyRatio:.3});
 await ops({action:'review_congestion',eventId:newEvent.id,reason});
 assert.equal((await ops()).routeReviews.find(x=>x.edge_id===newEdge&&x.review_kind==='CONGESTION').value,.3);
 await ops({action:'review_restriction',edgeId:newEdge,restriction:'OPEN',minutes:10,reason});
 const restored=findRoute(buildRoutingGraph(await publicTables()),'in_'+map.get(a),'in_'+map.get(b));assert.ok(restored.found);assert.equal(restored.distanceM,63.8);
 const ledger=(await pool.query('select operations_mappings from campus_geo.floor_replacement_migrations where replacement_id=$1',[rid])).rows[0];assert.deepEqual(ledger.operations_mappings,m);
 console.log(JSON.stringify({scope:'DISPOSABLE',hardware:2,cameras:2,closedRestrictionPreserved:true,absoluteExpiryPreserved:true,oldOccupancyHistoryPreserved:true,freshObservationRequired:true,legacyAndFutureCongestionBlocked:true,scheduledReviewOrderPreserved:true,supersessionMarkerPreview:true,exactTimestampPrecision:true,lateFailureRolledBack:true,deviceControlUnchanged:true,restoredRouteDistance:restored.distanceM}));
}finally{await pool.end();}
