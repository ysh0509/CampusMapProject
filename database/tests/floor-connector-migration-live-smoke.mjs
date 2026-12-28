import assert from 'node:assert/strict';
import {Pool} from 'pg';
import {readFile} from 'node:fs/promises';
import {buildRoutingGraph} from '../../js/campus/graph_manager.js';
import {findRoute} from '../../js/campus/pathfinder.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable only');
const pool=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME}),root='http://127.0.0.1:4174',api='/api/local/indoor',shared='/api/local/shared-structures',reason='DISPOSABLE SYNTHETIC physical connector and measured mapping';
let cookie;async function call(url,body,expected=200){const r=await fetch(root+url,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Local-Validation':'true'})},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();assert.equal(r.status,expected,JSON.stringify(j));return {j,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
const indoor=(b,c)=>call(api,b,c).then(x=>x.j),publicTables=()=>call('/api/campus/snapshot').then(x=>x.j.tables),base64=async p=>(await readFile(p)).toString('base64');
try{
 cookie=(await call('/api/campus/auth/login',{email:'synthetic-admin@example.invalid',password:'synthetic-local-only-2026'})).cookie;
 const state=await indoor(),building=state.buildings.find(b=>b.code==='DGU-SEOUL-B025'),otherBuilding=state.buildings.find(b=>b.code==='DGU-SEOUL-B026');
 assert.ok(building&&otherBuilding);
 const floor=await indoor({action:'create_floor',buildingId:building.id,floorKey:'MAPEXT1',label:'DISPOSABLE CONNECTOR MIGRATION'}),upper=await indoor({action:'create_floor',buildingId:building.id,floorKey:'MAPEXT2',label:'DISPOSABLE UPPER'}),other=await indoor({action:'create_floor',buildingId:otherBuilding.id,floorKey:'MAPEXT3',label:'DISPOSABLE SHARED FLOOR'});
 const one=await base64(process.env.CAMPUS_MIGRATION_PNG1),two=await base64(process.env.CAMPUS_MIGRATION_PNG2),first=await indoor({action:'upload_and_analyze',floorId:floor.id,base64:one,confirmDuplicateSource:true});
 assert.equal(first.analysis.status,'REVIEW_REQUIRED');await indoor({action:'review_redraw',reconstructionId:first.analysis.id,decision:'APPROVED',reason});const scale={a:[0,0],b:[10,0],metres:1};await indoor({action:'approve_scale',planId:first.plan.id,...scale});
 const initial=(await indoor()).candidates.filter(c=>c.original_payload.reconstructionId===first.analysis.id),oldNodes=[],oldEdges=[];
 async function approve(c){return (await indoor({action:'review',candidateId:c.id,decision:'APPROVED',reason})).promotedId;}
 for(const c of initial.filter(c=>c.entity_kind==='NODE'))oldNodes.push({id:await approve(c),key:c.original_payload.localKey,kind:c.original_payload.kind});
 for(const c of initial.filter(c=>c.entity_kind==='EDGE'))oldEdges.push({id:await approve(c),key:c.original_payload.localKey,from:c.original_payload.fromCandidateId,to:c.original_payload.toCandidateId});
 const a=oldNodes.find(n=>n.key==='n1').id,b=oldNodes.find(n=>n.key==='n2').id;
 const manual=async(planId,kind,name,point)=>approve(await indoor({action:'propose_node',planId,kind,name,point}));
 const stair=await manual(first.plan.id,'STAIR','DISPOSABLE stair A',[400,310]),elev=await manual(first.plan.id,'ELEVATOR','DISPOSABLE elevator A',[500,310]);
 oldNodes.push({id:stair,key:'stair',kind:'STAIR'},{id:elev,key:'elev',kind:'ELEVATOR'});
 const internal=async(fromNodeId,toNodeId)=>approve(await indoor({action:'propose_edge',fromNodeId,toNodeId,kind:'WALK',direction:'BIDIRECTIONAL'}));
 const walkStair=await internal(a,stair),walkElev=await internal(b,elev);
 const upperPlan=(await indoor({action:'upload_plan',floorId:upper.id,base64:await base64(process.env.CAMPUS_TEST_PNG2),confirmDuplicateSource:true})).id,otherPlan=(await indoor({action:'upload_plan',floorId:other.id,base64:await base64(process.env.CAMPUS_TEST_PNG2),confirmDuplicateSource:true})).id;
 const stairB=await manual(upperPlan,'STAIR','DISPOSABLE stair B',[50,50]),elevB=await manual(upperPlan,'ELEVATOR','DISPOSABLE elevator B',[80,50]),sharedB=await manual(otherPlan,'WAYPOINT','DISPOSABLE shared B',[70,50]);
 const outer=(await publicTables()).outdoor_nodes[0].id;
 const oldTransfer=await approve(await indoor({action:'propose_transfer',fromNodeId:outer,toNodeId:a,direction:'BIDIRECTIONAL',distanceM:1.5,name:'DISPOSABLE entrance'}));
 const oldStair=await approve(await indoor({action:'propose_vertical',fromNodeId:stair,toNodeId:stairB,kind:'STAIRS',direction:'BIDIRECTIONAL',distanceM:4}));
 const oldElev=await approve(await indoor({action:'propose_vertical',fromNodeId:elev,toNodeId:elevB,kind:'ELEVATOR',direction:'BIDIRECTIONAL',distanceM:5}));
 const structures=(await call(shared)).j,structure=structures.structures.find(s=>s.code==='DGU-STRUCTURE-NAMSAN-NEW-ENGINEERING');assert.ok(structure);
 for(const bid of [building.id,otherBuilding.id])await call(shared,{action:'review_structure_member',structureId:structure.id,buildingId:bid,state:'VERIFIED',source:'DISPOSABLE fixture',reason,confirmObserved:true});
 const link=(await call(shared,{action:'verify_structure_floor_link',structureId:structure.id,fromFloorId:floor.id,toFloorId:other.id,connectorClass:'PASSAGE',elevationDifferenceM:0,source:'DISPOSABLE fixture',reason,confirmObserved:true})).j.id;
 const oldShared=await approve(await indoor({action:'propose_shared_connector',fromNodeId:b,toNodeId:sharedB,kind:'WALK',direction:'FORWARD',distanceM:6,sharedStructureLinkId:link}));
 const oldEntrance=(await pool.query('select * from campus_flow.entrances where indoor_node_id=$1 and outdoor_node_id=$2 and is_active',[a,outer])).rows[0];assert.ok(oldEntrance);
 const before=await publicTables(),oldGraph=buildRoutingGraph(before),routes=[
  {from:'out_'+outer,to:'in_'+stairB,mode:'optimal'},
  {from:'out_'+outer,to:'in_'+elevB,mode:'stairs_avoid'},
  {from:'out_'+outer,to:'in_'+sharedB,mode:'fastest'}].map(v=>({...v,result:findRoute(oldGraph,v.from,v.to,v.mode)}));assert.ok(routes.every(v=>v.result.found));assert.equal(findRoute(oldGraph,'out_'+outer,'in_'+stairB,'stairs_avoid').found,false);
 const draft=await indoor({action:'upload_draft_and_analyze',floorId:floor.id,base64:two,confirmDuplicateSource:true});assert.equal(draft.analysis.status,'REVIEW_REQUIRED');await indoor({action:'review_redraw',reconstructionId:draft.analysis.id,decision:'APPROVED',reason});
 const rid=draft.plan.replacement.id,preview=async()=>(await call('/api/local/indoor/replacement-preview/'+rid)).j;
 let p=await preview();assert.deepEqual(p.blockers,[]);assert.equal(p.connectors.length,4);
 const da=p.draftNodes.find(c=>c.original_payload.localKey==='n1').id,db=p.draftNodes.find(c=>c.original_payload.localKey==='n2').id,de=p.draftEdges[0].id;
 const dn=async(kind,name,point)=>indoor({action:'propose_migration_node',replacementId:rid,reason,confirmObserved:true,kind,name,point});
 const ds=await dn('STAIR','DISPOSABLE draft stair',[400,310]),dv=await dn('ELEVATOR','DISPOSABLE draft elevator',[500,310]);
 await indoor({action:'review',candidateId:ds.id,decision:'APPROVED',reason},409);
 await indoor({action:'propose_migration_node',replacementId:rid,reason,confirmObserved:true,kind:'STAIR',name:'duplicate',point:[400,310]},409);
 const edge=(fromCandidateId,toCandidateId,waypoints=[])=>({action:'propose_migration_edge',replacementId:rid,reason,confirmObserved:true,fromCandidateId,toCandidateId,kind:'WALK',direction:'BIDIRECTIONAL',waypoints});
 await indoor(edge(da,ds.id,[[400,100]]),409);const dws=await indoor(edge(da,ds.id)),dwe=await indoor(edge(db,dv.id));
 p=await preview();assert.deepEqual(p.blockers,[]);assert.equal(p.nodes.length,4);assert.equal(p.edges.length,3);assert.equal(p.connectors.length,4);
 const nodeMappings=[{oldId:a,candidateId:da},{oldId:b,candidateId:db},{oldId:stair,candidateId:ds.id},{oldId:elev,candidateId:dv.id}],edgeMappings=[{oldId:oldEdges[0].id,candidateId:de},{oldId:walkStair,candidateId:dws.id},{oldId:walkElev,candidateId:dwe.id}],connectorMappings=p.connectors.map(c=>({oldId:c.id,distanceM:Number(c.edge.distance_m),confirmPhysical:true}));
 const body={action:'activate_mapped_replacement',replacementId:rid,graphToken:p.graphToken,nodeMappings,edgeMappings,connectorMappings,scale,confirmObserved:true,confirmMapping:true,confirmMeasuredScale:true,confirmConnectorMappings:true,reason};
 await indoor({...body,connectorMappings:connectorMappings.slice(1)},400);await indoor({...body,confirmConnectorMappings:false},400);await indoor({...body,connectorMappings:connectorMappings.map((x,i)=>i===0?{...x,confirmPhysical:false}:x)},400);
 assert.deepEqual(await publicTables(),before);
 await call(shared,{action:'review_structure_floor_link',linkId:link,state:'REVOKED',source:'DISPOSABLE revocation',reason,confirmObserved:true});
 const blocked=await preview();assert.ok(blocked.blockers.some(x=>x.key==='external_edges'));await indoor({...body,graphToken:blocked.graphToken},409);
 await call(shared,{action:'review_structure_floor_link',linkId:link,state:'VERIFIED',source:'DISPOSABLE reverify',reason,confirmObserved:true});
 const current=await preview();assert.deepEqual(current.blockers,[]);assert.notEqual(current.graphToken,p.graphToken);await indoor(body,409);
 // Simulate a late database failure after the old graph has been retired:
 // the transaction must restore all old nodes, edges, entrance and plan.
 await pool.query(`create function campus_flow.synthetic_connector_abort() returns trigger language plpgsql as $$begin if new.scope='TRANSFER' then raise exception 'DISPOSABLE LATE CONNECTOR FAILURE';end if;return new;end$$; create trigger synthetic_connector_abort before insert on campus_flow.routing_edges for each row execute function campus_flow.synthetic_connector_abort()`);
 try{await indoor({...body,graphToken:current.graphToken},500);}finally{await pool.query('drop trigger synthetic_connector_abort on campus_flow.routing_edges;drop function campus_flow.synthetic_connector_abort()');}
 const rollback=await preview();assert.equal(rollback.graphToken,current.graphToken);assert.deepEqual(await publicTables(),before);assert.equal((await pool.query('select is_active from campus_flow.entrances where id=$1',[oldEntrance.id])).rows[0].is_active,true);
 const result=await indoor({...body,graphToken:rollback.graphToken});assert.equal(result.state,'ACTIVATED');assert.equal(result.mapped.connectorMappings.length,4);assert.equal(result.mapped.entranceMappings.length,1);assert.equal(result.mapped.entranceMappings[0].oldId,oldEntrance.id);
 const next=await publicTables(),g=buildRoutingGraph(next);for(const r of routes){const q=findRoute(g,r.from,r.to,r.mode);assert.ok(q.found);assert.equal(q.distanceM,r.result.distanceM);}
 assert.equal(findRoute(g,'out_'+outer,'in_'+stairB,'stairs_avoid').found,false);
 for(const m of result.mapped.connectorMappings){const old=(await pool.query('select is_active from campus_flow.routing_edges where id=$1',[m.oldId])).rows[0],fresh=(await pool.query('select is_active,path_geometry,kind::text,direction::text,shared_structure_link_id from campus_flow.routing_edges where id=$1',[m.newId])).rows[0];assert.equal(old.is_active,false);assert.equal(fresh.is_active,true);assert.equal(fresh.path_geometry,null);assert.equal(fresh.kind,m.kind);assert.equal(fresh.direction,m.direction);assert.equal(fresh.shared_structure_link_id,m.sharedStructureLinkId);}
 const newEntrance=(await pool.query('select * from campus_flow.entrances where id=$1',[result.mapped.entranceMappings[0].newId])).rows[0];assert.equal(newEntrance.name,oldEntrance.name);assert.equal(newEntrance.outdoor_node_id,outer);assert.equal((await pool.query('select is_active from campus_flow.entrances where id=$1',[oldEntrance.id])).rows[0].is_active,false);
 const audit=(await pool.query('select connector_mappings,entrance_mappings from campus_geo.floor_replacement_migrations where replacement_id=$1',[rid])).rows[0];assert.deepEqual(audit.connector_mappings,result.mapped.connectorMappings);assert.deepEqual(audit.entrance_mappings,result.mapped.entranceMappings);
 console.log(JSON.stringify({scope:'DISPOSABLE',connectorMapping:4,entranceMapping:1,types:result.mapped.connectorMappings.map(x=>x.relation),exactRouteDistances:routes.map(x=>x.result.distanceM),noPlanarConnectorGeometry:true,manualDraftCandidate:true,wallsBlocked:true,missingConfirmationBlocked:true,staleSharedReviewBlocked:true,lateRollbackPreserved:true,stairsAvoidPreserved:true}));
}finally{await pool.end();}
