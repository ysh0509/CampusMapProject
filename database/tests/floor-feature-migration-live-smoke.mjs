import assert from 'node:assert/strict';import {Pool} from 'pg';import {readFile} from 'node:fs/promises';import {buildRoutingGraph} from '../../js/campus/graph_manager.js';import {findRoute} from '../../js/campus/pathfinder.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable only');
const pool=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME}),root='http://127.0.0.1:4174',api='/api/local/indoor',reason='DISPOSABLE SYNTHETIC feature correspondence';let cookie;
async function call(url,body,expected=200){const r=await fetch(root+url,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Local-Validation':'true'})},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();assert.equal(r.status,expected,JSON.stringify(j));return {j,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
const indoor=(b,c)=>call(api,b,c).then(r=>r.j),publicTables=()=>call('/api/campus/snapshot').then(r=>r.j.tables),base64=async p=>(await readFile(p)).toString('base64');
try{
 cookie=(await call('/api/campus/auth/login',{email:'synthetic-admin@example.invalid',password:'synthetic-local-only-2026'})).cookie;
 const s=await indoor(),building=s.buildings.find(b=>b.code==='DGU-SEOUL-B021'),floor=await indoor({action:'create_floor',buildingId:building.id,floorKey:'FEATUREMIG',label:'DISPOSABLE ROOM AND FACILITY MIGRATION'});
 const first=await indoor({action:'upload_and_analyze',floorId:floor.id,base64:await base64(process.env.CAMPUS_FEATURE_MIGRATION_PNG1),confirmDuplicateSource:true});assert.equal(first.analysis.status,'REVIEW_REQUIRED');
 await indoor({action:'review_redraw',reconstructionId:first.analysis.id,decision:'APPROVED',reason});const scale={a:[0,0],b:[10,0],metres:1};await indoor({action:'approve_scale',planId:first.plan.id,...scale});
 async function approve(c){return (await indoor({action:'review',candidateId:c.id,decision:'APPROVED',reason})).promotedId;}
 const cands=(await indoor()).candidates.filter(c=>c.original_payload.reconstructionId===first.analysis.id),oldNodes=[],oldEdges=[];
 for(const c of cands.filter(c=>c.entity_kind==='NODE'))oldNodes.push({id:await approve(c),p:c.original_payload});
 for(const c of cands.filter(c=>c.entity_kind==='EDGE'))oldEdges.push({id:await approve(c),p:c.original_payload});
 const doors=oldNodes.filter(n=>n.p.kind==='ROOM_DOOR');assert.ok(doors.length>=4,doors.length);
 for(let i=0;i<doors.length;i++){const n=doors[i];await indoor({action:'review_room_label',reconstructionId:first.analysis.id,featureOrdinal:n.p.roomFeatureOrdinal,decision:'APPROVED',label:'DISPOSABLE LECTURE ROOM '+i,doorNodeId:n.id,reason});}
 const features=(await pool.query(`select ordinal,kind,st_asgeojson(geometry)::jsonb->'coordinates' point from campus_geo.floor_vector_features where reconstruction_id=$1 and kind in('EXIT','RESTROOM') order by ordinal`,[first.analysis.id])).rows,exit=features.find(x=>x.kind==='EXIT'),restroom=features.find(x=>x.kind==='RESTROOM');assert.ok(exit&&restroom);
 const entranceNode=await approve(await indoor({action:'propose_node',planId:first.plan.id,point:exit.point,kind:'ENTRANCE',name:'DISPOSABLE exit entrance'}));oldNodes.push({id:entranceNode,p:{kind:'ENTRANCE',name:'DISPOSABLE exit entrance',point:exit.point,localKey:'manual-exit'}});
 const nearest=oldNodes.filter(n=>n.p.kind==='WAYPOINT'||n.p.kind==='INTERSECTION'||n.p.kind==='TURN').sort((a,b)=>Math.hypot(a.p.point[0]-exit.point[0],a.p.point[1]-exit.point[1])-Math.hypot(b.p.point[0]-exit.point[0],b.p.point[1]-exit.point[1]))[0];
 const exitEdge=await approve(await indoor({action:'propose_edge',fromNodeId:entranceNode,toNodeId:nearest.id,kind:'WALK',direction:'BIDIRECTIONAL'}));oldEdges.push({id:exitEdge,p:{localKey:'manual-exit-edge'}});
 await indoor({action:'review_facility',reconstructionId:first.analysis.id,featureOrdinal:exit.ordinal,decision:'APPROVED',facilityType:'EXIT',label:'DISPOSABLE VERIFIED EXIT',nodeId:entranceNode,reason});
 await indoor({action:'review_facility',reconstructionId:first.analysis.id,featureOrdinal:restroom.ordinal,decision:'APPROVED',facilityType:'RESTROOM',label:'DISPOSABLE VERIFIED RESTROOM',reason});
 const before=await publicTables(),g=buildRoutingGraph(before),routes=doors.map(n=>findRoute(g,'in_'+nearest.id,'in_'+n.id));assert.ok(routes.every(r=>r.found));
 const draft=await indoor({action:'upload_draft_and_analyze',floorId:floor.id,base64:await base64(process.env.CAMPUS_FEATURE_MIGRATION_PNG2),confirmDuplicateSource:true});assert.equal(draft.analysis.status,'REVIEW_REQUIRED');await indoor({action:'review_redraw',reconstructionId:draft.analysis.id,decision:'APPROVED',reason});
 const rid=draft.plan.replacement.id,preview=async()=>(await call('/api/local/indoor/replacement-preview/'+rid)).j;let p=await preview();assert.deepEqual(p.blockers,[]);assert.equal(p.rooms.length,doors.length);assert.equal(p.facilities.length,2);
 const draftEntrance=await indoor({action:'propose_migration_node',replacementId:rid,kind:'ENTRANCE',name:'DISPOSABLE draft exit',point:exit.point,reason,confirmObserved:true});
 const newNearest=p.draftNodes.find(c=>c.original_payload.localKey===nearest.p.localKey);assert.ok(newNearest);
 const draftExitEdge=await indoor({action:'propose_migration_edge',replacementId:rid,fromCandidateId:draftEntrance.id,toCandidateId:newNearest.id,kind:'WALK',direction:'BIDIRECTIONAL',reason,confirmObserved:true});
 p=await preview();assert.deepEqual(p.blockers,[]);
 const nodeMappings=oldNodes.map(n=>({oldId:n.id,candidateId:n.p.localKey==='manual-exit'?draftEntrance.id:p.draftNodes.find(c=>c.original_payload.localKey===n.p.localKey).id}));
 const edgeMappings=oldEdges.map(e=>({oldId:e.id,candidateId:e.p.localKey==='manual-exit-edge'?draftExitEdge.id:p.draftEdges.find(c=>c.original_payload.localKey===e.p.localKey).id}));
 const roomMappings=p.rooms.map(r=>({oldOrdinal:r.ordinal,newOrdinal:p.draftRooms.find(f=>f.ordinal===r.ordinal).ordinal,confirmPhysical:true}));
 const facilityMappings=p.facilities.map(r=>({oldOrdinal:r.ordinal,newOrdinal:p.draftFacilities.find(f=>f.ordinal===r.ordinal).ordinal,confirmPhysical:true}));
 const body={action:'activate_mapped_replacement',replacementId:rid,graphToken:p.graphToken,nodeMappings,edgeMappings,roomMappings,facilityMappings,scale,confirmObserved:true,confirmMapping:true,confirmMeasuredScale:true,confirmFeatureMappings:true,reason};
 await indoor({...body,roomMappings:roomMappings.slice(1)},400);await indoor({...body,confirmFeatureMappings:false},400);
 const wrongRooms=roomMappings.map(x=>({...x}));[wrongRooms[0].newOrdinal,wrongRooms[1].newOrdinal]=[wrongRooms[1].newOrdinal,wrongRooms[0].newOrdinal];await indoor({...body,roomMappings:wrongRooms},409);
 const wrongFacilities=facilityMappings.map(x=>({...x}));[wrongFacilities[0].newOrdinal,wrongFacilities[1].newOrdinal]=[wrongFacilities[1].newOrdinal,wrongFacilities[0].newOrdinal];await indoor({...body,facilityMappings:wrongFacilities},500);
 assert.deepEqual(await publicTables(),before);assert.equal((await preview()).graphToken,p.graphToken);
 const r=await indoor(body);assert.equal(r.mapped.roomMappings.length,doors.length);assert.equal(r.mapped.facilityMappings.length,2);
 const next=await publicTables(),ng=buildRoutingGraph(next),byOld=new Map(r.mapped.nodeMappings.map(x=>[x.oldId,x.newId]));
 for(let i=0;i<doors.length;i++){const q=findRoute(ng,'in_'+byOld.get(nearest.id),'in_'+byOld.get(doors[i].id));assert.ok(q.found);assert.equal(q.distanceM,routes[i].distanceM);assert.equal(next.indoor_nodes.find(n=>n.id===byOld.get(doors[i].id)).name,'DISPOSABLE LECTURE ROOM '+i);}
 const newImage=await(await fetch(root+'/api/campus/floor-redraw/'+draft.analysis.id)).text();assert.match(newImage,/DISPOSABLE VERIFIED EXIT/);assert.match(newImage,/DISPOSABLE VERIFIED RESTROOM/);assert.match(newImage,/DISPOSABLE LECTURE ROOM/);assert.equal((await fetch(root+'/api/campus/floor-redraw/'+first.analysis.id)).status,404);
 const ledger=(await pool.query('select room_mappings,facility_mappings from campus_geo.floor_replacement_migrations where replacement_id=$1',[rid])).rows[0];assert.deepEqual(ledger.room_mappings,r.mapped.roomMappings);assert.deepEqual(ledger.facility_mappings,r.mapped.facilityMappings);
 assert.equal((await pool.query('select count(*)::int n from campus_geo.current_room_reviews where reconstruction_id=$1',[first.analysis.id])).rows[0].n,doors.length);
 assert.equal((await pool.query('select count(*)::int n from campus_geo.current_facility_reviews where reconstruction_id=$1',[first.analysis.id])).rows[0].n,2);
 // A map-only floor may have reviewed semantic features before routing
 // has been built; the same explicit review can migrate it without inventing nodes.
 const labelFloor=await indoor({action:'create_floor',buildingId:building.id,floorKey:'FEATUREONLY',label:'DISPOSABLE SEMANTIC ONLY'});
 const only=await indoor({action:'upload_and_analyze',floorId:labelFloor.id,base64:await base64(process.env.CAMPUS_FEATURE_MIGRATION_PNG1),confirmDuplicateSource:true});await indoor({action:'review_redraw',reconstructionId:only.analysis.id,decision:'APPROVED',reason});
 const semanticState=await indoor(),onlyRoom=semanticState.rooms.find(x=>x.reconstruction_id===only.analysis.id),onlyFacility=semanticState.facilities.find(x=>x.reconstruction_id===only.analysis.id&&x.kind==='EXIT');
 await indoor({action:'review_room_label',reconstructionId:only.analysis.id,featureOrdinal:onlyRoom.ordinal,decision:'APPROVED',label:'DISPOSABLE UNLINKED ROOM',reason});
 await indoor({action:'review_facility',reconstructionId:only.analysis.id,featureOrdinal:onlyFacility.ordinal,decision:'APPROVED',facilityType:'EXIT',label:'DISPOSABLE UNLINKED EXIT',reason});
 const onlyDraft=await indoor({action:'upload_draft_and_analyze',floorId:labelFloor.id,base64:await base64(process.env.CAMPUS_FEATURE_MIGRATION_PNG2),confirmDuplicateSource:true});await indoor({action:'review_redraw',reconstructionId:onlyDraft.analysis.id,decision:'APPROVED',reason});
 const onlyRid=onlyDraft.plan.replacement.id,onlyPreview=(await call('/api/local/indoor/replacement-preview/'+onlyRid)).j;assert.deepEqual(onlyPreview.blockers,[]);assert.equal(onlyPreview.nodes.length,0);assert.equal(onlyPreview.rooms.length,1);assert.equal(onlyPreview.facilities.length,1);
 await indoor({action:'activate_replacement',replacementId:onlyRid,confirmObserved:true,reason},409);
 const onlyResult=await indoor({action:'activate_mapped_replacement',replacementId:onlyRid,graphToken:onlyPreview.graphToken,nodeMappings:[],edgeMappings:[],connectorMappings:[],roomMappings:[{oldOrdinal:onlyRoom.ordinal,newOrdinal:onlyRoom.ordinal,confirmPhysical:true}],facilityMappings:[{oldOrdinal:onlyFacility.ordinal,newOrdinal:onlyFacility.ordinal,confirmPhysical:true}],scale,confirmObserved:true,confirmMapping:true,confirmMeasuredScale:true,confirmFeatureMappings:true,reason});
 assert.equal(onlyResult.mapped.nodeMappings.length,0);assert.equal(onlyResult.mapped.roomMappings[0].newDoorNodeId,null);assert.equal(onlyResult.mapped.facilityMappings[0].newNodeId,null);
 const onlySvg=await(await fetch(root+'/api/campus/floor-redraw/'+onlyDraft.analysis.id)).text();assert.match(onlySvg,/DISPOSABLE UNLINKED ROOM/);assert.match(onlySvg,/DISPOSABLE UNLINKED EXIT/);
 console.log(JSON.stringify({scope:'DISPOSABLE',reviewedRooms:doors.length,reviewedFacilities:2,exactRoomRoutes:routes.length,roomDoorBindingPreserved:true,facilityNodeBindingPreserved:true,unlinkedFacilityPreserved:true,duplicateWrongRoomDenied:true,wrongFacilityRollback:true,oldReviewHistoryPreserved:true,semanticOnlyNoInventedNodes:true}));
}finally{await pool.end();}
