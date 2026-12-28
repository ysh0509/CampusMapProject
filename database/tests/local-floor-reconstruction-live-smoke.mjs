// Explicit disposable local DB. No user photographs are committed to tests.
import assert from 'node:assert/strict';import {Pool} from 'pg';import {readFile} from 'node:fs/promises';import {loadGraph} from '../../js/campus/graph_manager.js';import {findPath} from '../../js/campus/pathfinder.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Explicit disposable DB required');
const pool=new Pool({host:'127.0.0.1',port:55432,database:process.env.LOCAL_DB_NAME,user:'campus_flow'}),root='http://127.0.0.1:4174';let cookie;const checks=[];const mark=v=>{checks.push(v);console.log('PASS',v);};
const api='/api/local/indoor';async function call(uri,body,expected=200){const r=await fetch(root+uri,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Local-Validation':'true'})},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();assert.equal(r.status,expected,JSON.stringify(j));return {j,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
try{
 cookie=(await call('/api/campus/auth/login',{email:'synthetic-admin@example.invalid',password:'synthetic-local-only-2026'})).cookie;const data=(await call(api)).j;assert.equal(data.floorCatalog.length,32);const b=data.buildings.find(v=>v.code==='DGU-SEOUL-B021');assert.ok(b);const f=(await call(api,{action:'create_floor',buildingId:b.id,floorKey:'3M',label:'SYNTHETIC 3M'})).j;assert.equal(f.floor_key,'3M');mark('official registry and manual non-integer floor key');
 const sourceBytes=await readFile(process.env.CAMPUS_AUTO_PLAN_PNG);const uploaded=(await call(api,{action:'upload_and_analyze',floorId:f.id,base64:sourceBytes.toString('base64')})).j;const {plan,analysis}=uploaded;assert.equal(analysis.status,'REVIEW_REQUIRED',JSON.stringify(analysis));assert.ok(analysis.nodeCount>=2&&analysis.edgeCount>=1);assert.ok(analysis.generatedCandidates>=3);mark('actual CV upload auto vector + graph candidates');
 const privateSvg=await fetch(root+`/api/local/indoor/redraw/${analysis.id}`,{headers:{Cookie:cookie}});const draft=await privateSvg.text();assert.equal(privateSvg.status,200);assert.match(draft,/<polyline/);assert.doesNotMatch(draft,/<image|data:image|<script/i);assert.equal((await fetch(root+`/api/campus/floor-redraw/${analysis.id}`)).status,404);assert.equal((await fetch(root+`/api/campus/floor-image/${plan.id}`)).status,404);mark('private redraw preview and no source/photo public exposure');
 const pending=(await call(api)).j.candidates.filter(c=>c.original_payload.reconstructionId===analysis.id);const nodes=pending.filter(c=>c.entity_kind==='NODE');const edges=pending.filter(c=>c.entity_kind==='EDGE');assert.equal(pending.length,analysis.generatedCandidates);await call(api,{action:'review',candidateId:nodes[0].id,decision:'APPROVED'},409);mark('candidate approval blocked until redraw approval');
 await call(api,{action:'review_redraw',reconstructionId:analysis.id,decision:'APPROVED'});await call(api,{action:'review_redraw',reconstructionId:analysis.id,decision:'APPROVED'},409);const image=await fetch(root+`/api/campus/floor-redraw/${analysis.id}`);assert.equal(image.status,200);assert.match(image.headers.get('Content-Type'),/image\/svg\+xml/);assert.doesNotMatch(await image.text(),/<image|data:image/i);mark('approved independently rendered SVG only');
 const rooms=(await call(api)).j.rooms.filter(r=>r.reconstruction_id===analysis.id);if(process.env.CAMPUS_EXPECT_ROOMS==='1'){assert.ok(rooms.length>=6);assert.match(draft,/<polygon/);assert.match(draft,/미확인 공간/);await call(api,{action:'review_room_label',reconstructionId:analysis.id,featureOrdinal:rooms[0].ordinal,decision:'APPROVED',label:'SYNTHETIC ROOM A'});const reviewed=await (await fetch(root+`/api/campus/floor-redraw/${analysis.id}`)).text();assert.match(reviewed,/SYNTHETIC ROOM A/);assert.doesNotMatch(reviewed,/미확인 공간/);mark('room polygon and independently reviewed public room label');}
 await call(api,{action:'review',candidateId:edges[0].id,decision:'APPROVED'},409);for(const n of nodes)await call(api,{action:'review',candidateId:n.id,decision:'APPROVED'});await call(api,{action:'review',candidateId:edges[0].id,decision:'APPROVED'},409);mark('automatic edge requires endpoints and approved physical scale');
 await call(api,{action:'approve_scale',planId:plan.id,a:[0,0],b:[analysis.quality.metrics?.routeMaskPixels?10:10,0],metres:1});for(const edge of edges)await call(api,{action:'review',candidateId:edge.id,decision:'APPROVED'});const snap=(await call('/api/campus/snapshot')).j;const floor=snap.tables.floors.find(v=>v.id===f.id);assert.equal(floor.map_image_url,`/api/campus/floor-redraw/${analysis.id}`);const published=snap.tables.indoor_nodes.filter(v=>v.floor_id===f.id);assert.equal(published.length,nodes.length);const graph=await loadGraph(snap);assert.ok(findPath(graph,'in_'+published[0].id,'in_'+published.at(-1).id)?.length>=2);mark('auto graph, explicit scale and vector floor publish together');
 if(process.env.CAMPUS_EXPECT_ACCESS==='1'){
  assert.ok(analysis.quality.accessGraph.accepted.length>=1);
  const state=(await call(api)).j;
  const doorCands=state.candidates.filter(v=>v.original_payload.reconstructionId===analysis.id&&v.original_payload.kind==='ROOM_DOOR'&&v.promoted_node_id);
  assert.equal(doorCands.length,6);
  assert.equal(new Set(doorCands.map(v=>v.original_payload.roomFeatureOrdinal)).size,6);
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
 // User-provided photo paths may be passed privately. Test additional supplied examples without publishing.
 const files=(process.env.CAMPUS_PRIVATE_PLAN_FILES||'').split('|').filter(Boolean);const outcomes=[];for(let i=0;i<files.length;i++){const b=data.buildings[i+1];const f=(await call(api,{action:'create_floor',buildingId:b.id,floorKey:'QA'+i,label:'PRIVATE QUALITY TEST'})).j;const r=(await call(api,{action:'upload_and_analyze',floorId:f.id,base64:(await readFile(files[i])).toString('base64')})).j;outcomes.push({status:r.analysis.status,nodes:r.analysis.nodeCount??0,edges:r.analysis.edgeCount??0,resubmitReasons:r.analysis.quality?.resubmitReasons?.map(v=>v.code??String(v))||[]});assert.equal(r.analysis.status,'HOLD');assert.equal(r.analysis.generatedCandidates,0);if(r.analysis.id)await call(api,{action:'review_redraw',reconstructionId:r.analysis.id,decision:'APPROVED'},409);}
 if(files.length)mark('all supplied photo quality holds preserve analysis only');
 console.log(JSON.stringify({checks:checks.length,fixture:'DISPOSABLE_SYNTHETIC',autoNodes:analysis.nodeCount,autoEdges:analysis.edgeCount,sourcePublic:false,privatePhotoQuality:outcomes}));
}finally{await pool.end();}
