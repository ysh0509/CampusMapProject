// Explicit disposable local DB. No user photographs are committed to tests.
import assert from 'node:assert/strict';import {Pool} from 'pg';import {readFile} from 'node:fs/promises';import {loadGraph} from '../../js/campus/graph_manager.js';import {findPath} from '../../js/campus/pathfinder.js';import {attachTemporaryAreaPoint} from '../../js/campus/walkable-areas.js';import {buildRoutingGraph} from '../../js/campus/graph_manager.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Explicit disposable DB required');
const pool=new Pool({host:'127.0.0.1',port:55432,database:process.env.LOCAL_DB_NAME,user:'campus_flow'}),root='http://127.0.0.1:4174';let cookie;const checks=[];const mark=v=>{checks.push(v);console.log('PASS',v);};
const api='/api/local/indoor';async function call(uri,body,expected=200){const r=await fetch(root+uri,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Local-Validation':'true'})},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();assert.equal(r.status,expected,JSON.stringify(j));return {j,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
try{
 cookie=(await call('/api/campus/auth/login',{email:'synthetic-admin@example.invalid',password:'synthetic-local-only-2026'})).cookie;const data=(await call(api)).j;assert.equal(data.floorCatalog.length,32);const b=data.buildings.find(v=>v.code==='DGU-SEOUL-B021');assert.ok(b);const f=(await call(api,{action:'create_floor',buildingId:b.id,floorKey:'3M',label:'SYNTHETIC 3M'})).j;assert.equal(f.floor_key,'3M');mark('official registry and manual non-integer floor key');
 const sourceBytes=await readFile(process.env.CAMPUS_AUTO_PLAN_PNG);const uploaded=(await call(api,{action:'upload_and_analyze',floorId:f.id,base64:sourceBytes.toString('base64')})).j;const {plan,analysis}=uploaded;assert.equal(analysis.status,'REVIEW_REQUIRED',JSON.stringify(analysis));assert.ok(analysis.nodeCount>=2&&analysis.edgeCount>=1);assert.ok(analysis.generatedCandidates>=3);mark('actual CV upload auto vector + graph candidates');
 const display=(await pool.query(`select count(*) filter(where display_geometry is not null)::int as valid, count(*) filter(where display_geometry is not null and campus_geo.validated_display_geometry(geometry,display_geometry) is null)::int as invalid from campus_geo.floor_vector_features where reconstruction_id=$1`,[analysis.id])).rows[0];assert.ok(display.valid>=1);assert.equal(display.invalid,0);const far=(await pool.query(`select campus_geo.validated_display_geometry(st_geomfromtext('POLYGON((0 0,10 0,10 10,0 10,0 0))'),st_geomfromtext('POLYGON((100 100,110 100,110 110,100 110,100 100))')) is null as rejected`)).rows[0];assert.ok(far.rejected);
 const privateSvg=await fetch(root+`/api/local/indoor/redraw/${analysis.id}`,{headers:{Cookie:cookie}});const draft=await privateSvg.text();assert.equal(privateSvg.status,200);assert.match(draft,/<polyline/);assert.doesNotMatch(draft,/<image|data:image|<script/i);const structural=await(await fetch(root+`/api/local/indoor/redraw/${analysis.id}?view=structure`,{headers:{Cookie:cookie}})).text();assert.match(structural,/<svg/);assert.doesNotMatch(structural,/<image|data:image|<script|stroke-dasharray="7 5"/i);assert.notEqual(structural,draft);assert.equal((await fetch(root+`/api/campus/floor-redraw/${analysis.id}`)).status,404);assert.equal((await fetch(root+`/api/campus/floor-image/${plan.id}`)).status,404);mark('private redraw preview and no source/photo public exposure');
 const pending=(await call(api)).j.candidates.filter(c=>c.original_payload.reconstructionId===analysis.id);const nodes=pending.filter(c=>c.entity_kind==='NODE');const edges=pending.filter(c=>c.entity_kind==='EDGE');assert.equal(pending.length,analysis.generatedCandidates);await call(api,{action:'review',candidateId:nodes[0].id,decision:'APPROVED'},409);mark('candidate approval blocked until redraw approval');
 await call(api,{action:'review_redraw',reconstructionId:analysis.id,decision:'APPROVED'});await call(api,{action:'review_redraw',reconstructionId:analysis.id,decision:'APPROVED'},409);const image=await fetch(root+`/api/campus/floor-redraw/${analysis.id}`);assert.equal(image.status,200);assert.match(image.headers.get('Content-Type'),/image\/svg\+xml/);assert.doesNotMatch(await image.text(),/<image|data:image/i);mark('approved independently rendered SVG only');
 const rooms=(await call(api)).j.rooms.filter(r=>r.reconstruction_id===analysis.id);if(process.env.CAMPUS_EXPECT_ROOMS==='1'){assert.ok(rooms.length>=6);assert.match(draft,/<polygon/);assert.match(draft,/미확인 공간/);await call(api,{action:'review_room_label',reconstructionId:analysis.id,featureOrdinal:rooms[0].ordinal,decision:'APPROVED',label:'SYNTHETIC ROOM A'});const reviewed=await (await fetch(root+`/api/campus/floor-redraw/${analysis.id}`)).text();assert.match(reviewed,/SYNTHETIC ROOM A/);assert.doesNotMatch(reviewed,/미확인 공간/);mark('room polygon and independently reviewed public room label');}
 await call(api,{action:'review',candidateId:edges[0].id,decision:'APPROVED'},409);for(const n of nodes)await call(api,{action:'review',candidateId:n.id,decision:'APPROVED'});await call(api,{action:'review',candidateId:edges[0].id,decision:'APPROVED'},409);mark('automatic edge requires endpoints and approved physical scale');
 if(process.env.CAMPUS_EXPECT_ACCESS==='1'){
  const state=(await call(api)).j;const door=state.candidates.find(v=>v.original_payload.reconstructionId===analysis.id&&v.original_payload.kind==='ROOM_DOOR'&&v.promoted_node_id);
  await call(api,{action:'review_room_label',reconstructionId:analysis.id,featureOrdinal:door.original_payload.roomFeatureOrdinal,decision:'APPROVED',label:'DISCONNECTED ROOM',doorNodeId:door.promoted_node_id},409);
 }
 await call(api,{action:'approve_scale',planId:plan.id,a:[0,0],b:[analysis.quality.metrics?.routeMaskPixels?10:10,0],metres:1});for(const edge of edges)await call(api,{action:'review',candidateId:edge.id,decision:'APPROVED'});const snap=(await call('/api/campus/snapshot')).j;const floor=snap.tables.floors.find(v=>v.id===f.id);assert.equal(floor.map_image_url,`/api/campus/floor-redraw/${analysis.id}`);const published=snap.tables.indoor_nodes.filter(v=>v.floor_id===f.id);assert.equal(published.length,nodes.length);const graph=await loadGraph(snap);assert.ok(findPath(graph,'in_'+published[0].id,'in_'+published.at(-1).id)?.length>=2);mark('auto graph, explicit scale and vector floor publish together');
 if(process.env.CAMPUS_EXPECT_ACCESS==='1'){
  assert.ok(analysis.quality.accessGraph.accepted.length>=1);
  const state=(await call(api)).j;
  const doorCands=state.candidates.filter(v=>v.original_payload.reconstructionId===analysis.id&&v.original_payload.kind==='ROOM_DOOR'&&v.promoted_node_id);
  assert.equal(doorCands.length,6);
  assert.equal(new Set(doorCands.map(v=>v.original_payload.roomFeatureOrdinal)).size,6);
  await call(api,{action:'review_room_label',reconstructionId:analysis.id,featureOrdinal:doorCands[1].original_payload.roomFeatureOrdinal,decision:'APPROVED',label:'WRONG ROOM',doorNodeId:doorCands[0].promoted_node_id},409);
  for(let i=0;i<doorCands.length;i++){
   const doorCand=doorCands[i];const ordinal=doorCand.original_payload.roomFeatureOrdinal;
   assert.ok(Number.isInteger(ordinal));
   await call(api,{action:'review_room_label',reconstructionId:analysis.id,featureOrdinal:ordinal,decision:'APPROVED',label:'SYNTHETIC CONNECTED LECTURE ROOM '+i,doorNodeId:doorCand.promoted_node_id});
  }
  const updated=(await call('/api/campus/snapshot')).j;const graph=await loadGraph(updated);
  const startNode=updated.tables.indoor_nodes.find(v=>v.floor_id===f.id&&v.type==='waypoint');
  for(let i=0;i<doorCands.length;i++){
   const dest=updated.tables.indoor_nodes.find(v=>v.id===doorCands[i].promoted_node_id);
   assert.equal(dest.name,'SYNTHETIC CONNECTED LECTURE ROOM '+i);
   assert.ok(findPath(graph,'in_'+startNode.id,'in_'+dest.id)?.length>=2);
   assert.equal((await pool.query('select source_kind::text from campus_flow.routing_nodes where id=$1',[dest.id])).rows[0].source_kind,'FLOOR_PLAN');
  }
  mark('automatically split exact corridor and route to reviewed lecture-room door');
 }
 if(process.env.CAMPUS_PDF_PLAN_FILE){
  const building=data.buildings.find(v=>v.id!==b.id);
  const pdfFloor=(await call(api,{action:'create_floor',buildingId:building.id,floorKey:'PDF2',label:'SYNTHETIC PDF PAGE 2'})).j;
  const pdfBytes=await readFile(process.env.CAMPUS_PDF_PLAN_FILE);
  const base64=pdfBytes.toString('base64');
  await call(api,{action:'upload_and_analyze',floorId:pdfFloor.id,base64,pageNumber:3},400);
  const r=(await call(api,{action:'upload_and_analyze',floorId:pdfFloor.id,base64,pageNumber:2})).j;
  assert.equal(r.plan.document.page,2);assert.equal(r.plan.document.pageCount,2);assert.equal(r.plan.document.textTokenCount,6);assert.equal(r.analysis.status,'REVIEW_REQUIRED');
  assert.equal(r.analysis.quality.metrics.nativePdfText.matched,6);
  const record=(await pool.query('select dp.*,d.private_object_key,d.page_count,p.checksum_sha256 from campus_geo.floor_plan_document_pages dp join campus_geo.floor_plan_documents d using(document_sha256) join campus_flow.floor_plans p on p.id=dp.plan_id where dp.plan_id=$1',[r.plan.id])).rows[0];
  assert.equal(record.rendered_sha256,record.checksum_sha256);assert.equal(record.page_number,2);
  assert.equal((await fetch(root+'/'+record.private_object_key)).status,404);
  assert.equal((await fetch(root+`/api/campus/floor-image/${r.plan.id}`)).status,404);
  const rooms=(await call(api)).j.rooms.filter(x=>x.reconstruction_id===r.analysis.id);
  assert.deepEqual(rooms.filter(v=>v.candidate_label).map(v=>v.candidate_label).sort(),['P501','P502','P503','P504','P505','P506']);
  mark('selected vector PDF page, source hashes and six native room labels, no public source');
 }
 if(process.env.CAMPUS_FACILITY_PLAN_FILE){
  const building=data.buildings.find(v=>v.id!==b.id);
  const floor=(await call(api,{action:'create_floor',buildingId:building.id,floorKey:'FACILITY',label:'SYNTHETIC FACILITY'})).j;
  const r=(await call(api,{action:'upload_and_analyze',floorId:floor.id,base64:(await readFile(process.env.CAMPUS_FACILITY_PLAN_FILE)).toString('base64')})).j;
  assert.equal(r.analysis.status,'REVIEW_REQUIRED');const id=r.analysis.id;
  assert.ok(r.analysis.quality.metrics.facilityCandidateCount>=4);
  const state=(await call(api)).j;const symbols=state.facilities.filter(v=>v.reconstruction_id===id);assert.deepEqual(symbols.map(v=>v.kind).sort(),['ELEVATOR','EXIT','RESTROOM','RESTROOM']);
  const exit=symbols.find(v=>v.kind==='EXIT');
  const params={action:'review_facility',reconstructionId:id,featureOrdinal:exit.ordinal,decision:'APPROVED',facilityType:'EXIT',label:'SYNTHETIC VERIFIED EXIT'};
  await call(api,params,409);
  await call(api,{action:'review_redraw',reconstructionId:id,decision:'APPROVED'});
  const image=await(await fetch(root+`/api/campus/floor-redraw/${id}`)).text();assert.doesNotMatch(image,/비상구 표식|SYNTHETIC VERIFIED EXIT/);
  await call(api,params);
  const newImage=await(await fetch(root+`/api/campus/floor-redraw/${id}`)).text();assert.match(newImage,/SYNTHETIC VERIFIED EXIT/);assert.doesNotMatch(newImage,/승강기 표식/);
  await call(api,{...params,decision:'REJECTED'});
  const rejected=await(await fetch(root+`/api/campus/floor-redraw/${id}`)).text();assert.doesNotMatch(rejected,/SYNTHETIC VERIFIED EXIT/);
  mark('facility pictograms review independently, public SVG hides unapproved and rejected symbols');
 }
 if(process.env.CAMPUS_EXPECT_HYBRID==='1'){
  const a=(await call(api,{action:'propose_node',planId:plan.id,name:'SYNTHETIC LOBBY PORTAL A',kind:'WAYPOINT',point:[110,180]})).j;
  const z=(await call(api,{action:'propose_node',planId:plan.id,name:'SYNTHETIC LOBBY PORTAL B',kind:'WAYPOINT',point:[280,180]})).j;
  const ap=(await call(api,{action:'review',candidateId:a.id,decision:'APPROVED'})).j.promotedId;
  const zp=(await call(api,{action:'review',candidateId:z.id,decision:'APPROVED'})).j.promotedId;
  const before=await loadGraph((await call('/api/campus/snapshot')).j);assert.equal(findPath(before,'in_'+ap,'in_'+zp).length,0);
  const body={action:'create_walkable_area',reconstructionId:analysis.id,name:'SYNTHETIC OPEN LOBBY',rings:[[[100,140],[290,140],[290,250],[100,250],[100,140]],[[175,155],[205,155],[205,205],[175,205],[175,155]]],portalNodeIds:[ap,zp],confirmReviewedArea:true};
  await call(api,{...body,confirmReviewedArea:false},400);
  const result=(await call(api,body)).j;
  const raw=(await call('/api/campus/snapshot')).j;assert.equal(raw.tables.walkable_areas.length,1);
  const area=raw.tables.walkable_areas[0];const temp=attachTemporaryAreaPoint(raw.tables,{floorId:f.id,x:120*1000/area.pixel_width,y:1000-180*1000/area.pixel_height,key:'start'});assert.ok(temp);assert.ok(findPath(buildRoutingGraph(temp.tables),'in_'+temp.nodeId,'in_'+zp).length>=4);assert.equal(attachTemporaryAreaPoint(raw.tables,{floorId:f.id,x:190*1000/area.pixel_width,y:1000-180*1000/area.pixel_height,key:'point'}),null);
  const g=await loadGraph(raw);const route=findPath(g,'in_'+ap,'in_'+zp);assert.ok(route.length>=4);assert.ok(route.some(k=>k.includes('area-')));
  assert.equal((await pool.query('select count(*)::int n from campus_flow.routing_edges where (from_node_id=$1 and to_node_id=$2) or (from_node_id=$2 and to_node_id=$1)',[ap,zp])).rows[0].n,0);
  await call(api,{action:'review_walkable_area',areaId:result.area_id,state:'CLOSED',confirmReviewedArea:true});
  const closed=await loadGraph((await call('/api/campus/snapshot')).j);assert.equal(findPath(closed,'in_'+ap,'in_'+zp).length,0);
  mark('hybrid walkable polygon obstacle avoidance, arbitrary position, portal binding and dynamic closure without stored pair routes');
  if(process.env.CAMPUS_EXPECT_HYBRID_BROWSER==='1')await call(api,{action:'review_walkable_area',areaId:result.area_id,state:'OPEN',confirmReviewedArea:true});
 }
 // User-provided photo paths may be passed privately. Test additional supplied examples without publishing.
 if(process.env.CAMPUS_GAP_PLAN_FILE){
  const floor=(await call(api,{action:'create_floor',buildingId:b.id,floorKey:'GAP1',label:'SYNTHETIC PRINTED MARKER GAP'})).j;
  const r=(await call(api,{action:'upload_and_analyze',floorId:floor.id,base64:(await readFile(process.env.CAMPUS_GAP_PLAN_FILE)).toString('base64')})).j;
  assert.equal(r.analysis.status,'HOLD');const gap=r.analysis.quality.proposedGaps[0];assert.ok(gap?.id&&gap.from&&gap.to);assert.deepEqual(r.analysis.quality.resubmitReasons.map(x=>x.code),['DISCONNECTED_GRAPH']);
  const body={action:'resolve_floor_gap',reconstructionId:r.analysis.id,gapIds:[gap.id],reason:'DISPOSABLE SYNTHETIC field confirmation only',confirmObserved:true};
  await call(api,{...body,confirmObserved:false},400);await call(api,{...body,gapIds:['invented']},409);
  const next=(await call(api,body)).j;assert.equal(next.status,'REVIEW_REQUIRED');assert.notEqual(next.id,r.analysis.id);assert.equal(next.quality.gapReview.componentsAfter,1);
  const duplicate=(await call(api,body)).j;assert.equal(duplicate.id,next.id);assert.equal(duplicate.duplicate,true);
  const before=(await pool.query('select status,is_active from campus_geo.floor_reconstructions where id=$1',[r.analysis.id])).rows[0];assert.deepEqual(before,{status:'HOLD',is_active:false});
  const candidates=(await call(api)).j.candidates.filter(c=>c.original_payload.reconstructionId===next.id);const nodes=candidates.filter(c=>c.entity_kind==='NODE'),edges=candidates.filter(c=>c.entity_kind==='EDGE');
  assert.equal(candidates.length,next.generatedCandidates);assert.ok(edges.some(c=>c.original_payload.localKey.startsWith('reviewed-gap')));
  await call(api,{action:'review',candidateId:nodes[0].id,decision:'APPROVED'},409);
  assert.equal((await fetch(root+'/api/campus/floor-redraw/'+next.id)).status,404);
  await call(api,{action:'review_redraw',reconstructionId:next.id,decision:'APPROVED',reason:'synthetic independent review'});
  await call(api,{action:'approve_scale',planId:r.plan.id,a:[0,0],b:[10,0],metres:1});
  for(const n of nodes)await call(api,{action:'review',candidateId:n.id,decision:'APPROVED'});
  for(const e of edges)await call(api,{action:'review',candidateId:e.id,decision:'APPROVED'});
  const snap=(await call('/api/campus/snapshot')).j,graph=await loadGraph(snap),published=snap.tables.indoor_nodes.filter(n=>n.floor_id===floor.id);assert.ok(published.length>=4);
  const left=published.slice().sort((a,b)=>a.x-b.x)[0],right=published.slice().sort((a,b)=>b.x-a.x)[0];assert.ok(findPath(graph,'in_'+left.id,'in_'+right.id).length>=4);
  mark('printed-marker gap resolved only into new review version, full independent approval and exact graph');
 }
 const files=[...(process.env.CAMPUS_QUALITY_FIXTURE_FILES||'').split('|').filter(Boolean),...(process.env.CAMPUS_PRIVATE_PLAN_FILES||'').split('|').filter(Boolean)];const outcomes=[];for(let i=0;i<files.length;i++){const b=data.buildings[i+1];const f=(await call(api,{action:'create_floor',buildingId:b.id,floorKey:'QA'+i,label:'PRIVATE QUALITY TEST'})).j;const r=(await call(api,{action:'upload_and_analyze',floorId:f.id,base64:(await readFile(files[i])).toString('base64'),confirmDuplicateSource:true})).j;outcomes.push({status:r.analysis.status,nodes:r.analysis.nodeCount??0,edges:r.analysis.edgeCount??0,resubmitReasons:r.analysis.quality?.resubmitReasons?.map(v=>v.code??String(v))||[]});assert.equal(r.analysis.status,'HOLD');assert.equal(r.analysis.generatedCandidates,0);if(r.analysis.id)await call(api,{action:'review_redraw',reconstructionId:r.analysis.id,decision:'APPROVED'},409);}
 if(files.length)mark('all supplied photo quality holds preserve analysis only');
 console.log(JSON.stringify({checks:checks.length,fixture:'DISPOSABLE_SYNTHETIC',autoNodes:analysis.nodeCount,autoEdges:analysis.edgeCount,sourcePublic:false,qualityHolds:outcomes,privatePhotoQuality:process.env.CAMPUS_PRIVATE_PLAN_FILES?outcomes:[]}));
}finally{await pool.end();}
