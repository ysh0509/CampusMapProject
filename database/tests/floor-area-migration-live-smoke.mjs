import assert from 'node:assert/strict';import {Pool} from 'pg';import {readFile} from 'node:fs/promises';import {buildRoutingGraph} from '../../js/campus/graph_manager.js';import {findRoute} from '../../js/campus/pathfinder.js';import {attachTemporaryAreaPoint} from '../../js/campus/walkable-areas.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable only');
const pool=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME}),root='http://127.0.0.1:4174',api='/api/local/indoor',reason='DISPOSABLE SYNTHETIC area remapping';let cookie;
async function call(url,body,expected=200){const r=await fetch(root+url,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Local-Validation':'true'})},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();assert.equal(r.status,expected,JSON.stringify(j));return {j,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
const indoor=(b,c)=>call(api,b,c).then(r=>r.j),publicTables=()=>call('/api/campus/snapshot').then(r=>r.j.tables),base64=async p=>(await readFile(p)).toString('base64');
try{
 cookie=(await call('/api/campus/auth/login',{email:'synthetic-admin@example.invalid',password:'synthetic-local-only-2026'})).cookie;
 const s=await indoor(),building=s.buildings.find(b=>b.code==='DGU-SEOUL-B021'),floor=await indoor({action:'create_floor',buildingId:building.id,floorKey:'AREAMIG',label:'DISPOSABLE AREA MIGRATION'});
 const first=await indoor({action:'upload_and_analyze',floorId:floor.id,base64:await base64(process.env.CAMPUS_MIGRATION_PNG1),confirmDuplicateSource:true});assert.equal(first.analysis.status,'REVIEW_REQUIRED');
 await indoor({action:'review_redraw',reconstructionId:first.analysis.id,decision:'APPROVED',reason});const scale={a:[0,0],b:[10,0],metres:1};await indoor({action:'approve_scale',planId:first.plan.id,...scale});
 async function approve(c){return(await indoor({action:'review',candidateId:c.id,decision:'APPROVED',reason})).promotedId;}
 const cands=(await indoor()).candidates.filter(c=>c.original_payload.reconstructionId===first.analysis.id),oldNodes=[],oldEdges=[];
 for(const c of cands.filter(c=>c.entity_kind==='NODE'))oldNodes.push({id:await approve(c),key:c.original_payload.localKey,point:c.original_payload.point});
 for(const c of cands.filter(c=>c.entity_kind==='EDGE'))oldEdges.push({id:await approve(c),key:c.original_payload.localKey});
 const pts=[[110,180],[280,180],[320,180],[530,180]],portals=[];
 for(let i=0;i<pts.length;i++){const id=await approve(await indoor({action:'propose_node',planId:first.plan.id,point:pts[i],kind:'WAYPOINT',name:'DISPOSABLE portal '+i}));portals.push(id);oldNodes.push({id,key:'manual-'+i,point:pts[i]});}
 const rings1=[[[100,140],[290,140],[290,250],[100,250],[100,140]],[[175,155],[205,155],[205,205],[175,205],[175,155]]],rings2=[[[310,140],[540,140],[540,250],[310,250],[310,140]]];
 const create=(name,rings,portalNodeIds)=>indoor({action:'create_walkable_area',reconstructionId:first.analysis.id,name,rings,portalNodeIds,confirmReviewedArea:true,reason,congestion:.2});
 const open=await create('DISPOSABLE RECREATE OPEN AREA',rings1,portals.slice(0,2)),closed=await create('DISPOSABLE RECREATE CLOSED AREA',rings2,portals.slice(2));await indoor({action:'review_walkable_area',areaId:closed.area_id,state:'CLOSED',congestion:.45,confirmReviewedArea:true,reason});
 const before=await publicTables(),g=buildRoutingGraph(before),route=findRoute(g,'in_'+portals[0],'in_'+portals[1]);assert.ok(route.found);assert.equal(findRoute(g,'in_'+portals[2],'in_'+portals[3]).found,false);
 const area=before.walkable_areas.find(x=>x.id===open.area_id);assert.ok(area);const temp=attachTemporaryAreaPoint(before,{floorId:floor.id,x:120*1000/area.pixel_width,y:1000-180*1000/area.pixel_height,key:'start'});assert.ok(temp);assert.equal(attachTemporaryAreaPoint(before,{floorId:floor.id,x:190*1000/area.pixel_width,y:1000-180*1000/area.pixel_height,key:'inside-hole'}),null);
 const draft=await indoor({action:'upload_draft_and_analyze',floorId:floor.id,base64:await base64(process.env.CAMPUS_MIGRATION_PNG2),confirmDuplicateSource:true});await indoor({action:'review_redraw',reconstructionId:draft.analysis.id,decision:'APPROVED',reason});
 const rid=draft.plan.replacement.id,preview=async()=>(await call('/api/local/indoor/replacement-preview/'+rid)).j;
 const draftManual=new Map();for(let i=0;i<pts.length;i++){const r=await indoor({action:'propose_migration_node',replacementId:rid,kind:'WAYPOINT',name:'DISPOSABLE draft portal '+i,point:pts[i],reason,confirmObserved:true});draftManual.set('manual-'+i,r.id);}
 const p=await preview();assert.deepEqual(p.blockers,[]);assert.equal(p.areas.length,2);
 const nodeMappings=oldNodes.map(n=>({oldId:n.id,candidateId:draftManual.get(n.key)||p.draftNodes.find(c=>c.original_payload.localKey===n.key).id})),edgeMappings=oldEdges.map(e=>({oldId:e.id,candidateId:p.draftEdges.find(c=>c.original_payload.localKey===e.key).id}));
 const areaMappings=[{oldId:open.area_id,newFeatureOrdinal:null,rings:rings1,confirmPhysical:true},{oldId:closed.area_id,newFeatureOrdinal:null,rings:rings2,confirmPhysical:true}];
 const body={action:'activate_mapped_replacement',replacementId:rid,graphToken:p.graphToken,nodeMappings,edgeMappings,areaMappings,scale,confirmObserved:true,confirmMapping:true,confirmMeasuredScale:true,confirmAreaMappings:true,reason};
 await indoor({...body,areaMappings:areaMappings.slice(1)},400);await indoor({...body,confirmAreaMappings:false},400);
 const bad=areaMappings.map(x=>({...x}));bad[0].rings=[[[100,140],[150,140],[150,190],[100,190],[100,140]]];await indoor({...body,areaMappings:bad},500);assert.deepEqual(await publicTables(),before);assert.equal((await preview()).graphToken,p.graphToken);
 const migrated=await indoor(body);assert.equal(migrated.mapped.areaMappings.length,2);const map=new Map(migrated.mapped.nodeMappings.map(x=>[x.oldId,x.newId])),next=await publicTables(),ng=buildRoutingGraph(next);
 assert.equal(findRoute(ng,'in_'+map.get(portals[0]),'in_'+map.get(portals[1])).distanceM,route.distanceM);assert.equal(findRoute(ng,'in_'+map.get(portals[2]),'in_'+map.get(portals[3])).found,false);
 const newOpen=migrated.mapped.areaMappings.find(x=>x.oldId===open.area_id),newClosed=migrated.mapped.areaMappings.find(x=>x.oldId===closed.area_id);assert.equal(newOpen.state,'OPEN');assert.equal(newOpen.congestion,.2);assert.equal(newClosed.state,'CLOSED');assert.equal(newClosed.congestion,.45);
 assert.ok(next.walkable_areas.some(x=>x.id===newOpen.newId));assert.ok(!next.walkable_areas.some(x=>x.id===newClosed.newId||x.id===open.area_id));const newArea=next.walkable_areas.find(x=>x.id===newOpen.newId);
 assert.equal(attachTemporaryAreaPoint(next,{floorId:floor.id,x:190*1000/newArea.pixel_width,y:1000-180*1000/newArea.pixel_height,key:'hole'}),null);
 const ledger=(await pool.query('select area_mappings from campus_geo.floor_replacement_migrations where replacement_id=$1',[rid])).rows[0];assert.deepEqual(ledger.area_mappings,migrated.mapped.areaMappings);
 console.log(JSON.stringify({scope:'DISPOSABLE',mappedAreas:2,openRouteDistanceExact:route.distanceM,closedStateAndCongestionPreserved:true,obstacleHolePreserved:true,wrongPortalRollback:true,oldAreasPreserved:true}));
}finally{await pool.end();}
