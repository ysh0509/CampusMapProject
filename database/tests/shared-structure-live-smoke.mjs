import assert from 'node:assert/strict';import {Pool} from 'pg';import {readFile} from 'node:fs/promises';import {indoorCommand} from '../../server/local-indoor.mjs';import {listSharedStructures,sharedStructureCommand} from '../../server/shared-structure-review.mjs';import {makeSnapshotReader} from '../../server/campus-public-data.mjs';import {buildRoutingGraph} from '../../js/campus/graph_manager.js';import {findRoute} from '../../js/campus/pathfinder.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable fixture only');
const pool=new Pool({host:'127.0.0.1',port:55432,database:process.env.LOCAL_DB_NAME,user:'campus_flow'}),actor='10000000-0000-0000-0000-000000000099',reason='DISPOSABLE SYNTHETIC SHARED STRUCTURE VERIFICATION',source='synthetic fixture, no real field assertion';
const indoor=b=>indoorCommand(pool,process.env.LOCAL_MEDIA_DIRECTORY,actor,b,false),shared=b=>sharedStructureCommand(pool,actor,{...b,confirmObserved:true,reason,source},false);
try{
 const state=await listSharedStructures(pool),structure=state.structures.find(s=>s.code==='DGU-STRUCTURE-NAMSAN-NEW-ENGINEERING');assert.ok(structure);
 const members=state.members.filter(m=>m.structure_id===structure.id);assert.equal(members.length,2);assert.ok(members.every(m=>m.state==='REPORTED'));
 assert.equal(state.access.filter(a=>a.structure_id===structure.id&&a.position===null).length,2);
 const [a,b]=await Promise.all(members.map((m,i)=>indoor({action:'create_floor',buildingId:m.building_id,floorKey:'SYNTH-SHARED-'+i,label:'SYNTHETIC SHARED'})));
 const [pa,pb]=await Promise.all([indoor({action:'upload_plan',floorId:a.id,base64:(await readFile(process.env.CAMPUS_TEST_PNG)).toString('base64'),confirmDuplicateSource:true}),indoor({action:'upload_plan',floorId:b.id,base64:(await readFile(process.env.CAMPUS_TEST_PNG2)).toString('base64'),confirmDuplicateSource:true})]);
 const linkBody={action:'verify_structure_floor_link',structureId:structure.id,fromFloorId:a.id,toFloorId:b.id,connectorClass:'PASSAGE',elevationDifferenceM:0};
 await assert.rejects(shared(linkBody),/verified physical structure membership/);
 for(const m of members)await shared({action:'review_structure_member',structureId:structure.id,buildingId:m.building_id,state:'VERIFIED'});
 const passage=await shared(linkBody),vertical=await shared({...linkBody,connectorClass:'VERTICAL',elevationDifferenceM:4.5});
 async function node(planId,kind,point){const p=await indoor({action:'propose_node',planId,kind,name:'SYNTHETIC '+kind,point});return (await indoor({action:'review',candidateId:p.id,decision:'APPROVED'})).promotedId;}
 const ea=await node(pa.id,'ENTRANCE',[10,10]),eb=await node(pb.id,'ENTRANCE',[10,10]),sa=await node(pa.id,'STAIR',[20,20]),sb=await node(pb.id,'STAIR',[20,20]);
 await assert.rejects(indoor({action:'propose_vertical',fromNodeId:sa,toNodeId:sb,kind:'STAIRS',distanceM:6}),/같은 건물/);
 await assert.rejects(indoor({action:'propose_shared_connector',fromNodeId:sa,toNodeId:sb,kind:'STAIRS',distanceM:6,sharedStructureLinkId:passage.id}),/연결 종류/);
 for(const [from,to,kind,link] of [[ea,eb,'WALK',passage],[sa,sb,'STAIRS',vertical]]){
  const c=await indoor({action:'propose_shared_connector',fromNodeId:from,toNodeId:to,kind,distanceM:6,sharedStructureLinkId:link.id});await indoor({action:'review',candidateId:c.id,decision:'APPROVED'});
 }
 const reader=makeSnapshotReader(pool,{checkRevision:true,ttlMs:0}),read=async()=>{const entry=await reader.read();return buildRoutingGraph(JSON.parse(entry.body).tables);};
 const graph=await read(),p=findRoute(graph,'in_'+ea,'in_'+eb),v=findRoute(graph,'in_'+sa,'in_'+sb);assert.ok(p.found&&v.found);assert.equal(graph.arcMap.get(p.arcIds[0]).connector_class,'PASSAGE');assert.equal(graph.arcMap.get(v.arcIds[0]).elevation_diff,4.5);assert.equal(findRoute(graph,'in_'+sa,'in_'+sb,'stairs_avoid').found,false);
 const db=(await pool.query("select count(*)::int n from campus_flow.routing_edges where shared_structure_link_id is not null and path_geometry is null")).rows[0].n;assert.equal(db,2);
 await shared({action:'review_structure_member',structureId:structure.id,buildingId:members[0].building_id,state:'REVOKED'});
 assert.equal(findRoute(await read(),'in_'+ea,'in_'+eb).found,false);assert.equal((await pool.query('update campus_flow.routing_edges set is_active=false where shared_structure_link_id=$1',[passage.id])).rowCount,1);
 console.log(JSON.stringify({reportedMembershipBlocked:true,verifiedPassage:true,vertical:true,stairsAvoid:true,noInventedPlanarGeometry:true,revocationHidesRoute:true,accessObservationsUnlocated:2}));
}finally{await pool.end();}
