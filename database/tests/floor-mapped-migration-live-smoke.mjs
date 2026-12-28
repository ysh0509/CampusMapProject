import assert from 'node:assert/strict';import {Pool} from 'pg';import {readFile} from 'node:fs/promises';import {buildRoutingGraph} from '../../js/campus/graph_manager.js';import {findRoute} from '../../js/campus/pathfinder.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable only');
const pool=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME}),root='http://127.0.0.1:4174',api='/api/local/indoor',reason='DISPOSABLE SYNTHETIC explicit mapping and measured scale';
let cookie;async function call(url,body,expected=200){const r=await fetch(root+url,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Local-Validation':'true'})},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();assert.equal(r.status,expected,JSON.stringify(j));return {j,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
const indoor=(body,code)=>call(api,body,code).then(r=>r.j);
const publicTables=()=>call('/api/campus/snapshot').then(r=>r.j.tables);
try{
 cookie=(await call('/api/campus/auth/login',{email:'synthetic-admin@example.invalid',password:'synthetic-local-only-2026'})).cookie;
 const state=await indoor(),building=state.buildings.find(b=>b.code==='DGU-SEOUL-B020'),floor=await indoor({action:'create_floor',buildingId:building.id,floorKey:'MAPMIG1',label:'SYNTHETIC MAPPED MIGRATION'});
 const base64=async p=>(await readFile(p)).toString('base64'),one=await base64(process.env.CAMPUS_MIGRATION_PNG1),two=await base64(process.env.CAMPUS_MIGRATION_PNG2);
 const first=await indoor({action:'upload_and_analyze',floorId:floor.id,base64:one,confirmDuplicateSource:true});assert.equal(first.analysis.status,'REVIEW_REQUIRED');
 await indoor({action:'review_redraw',reconstructionId:first.analysis.id,decision:'APPROVED',reason});const scale={a:[0,0],b:[10,0],metres:1};
 await indoor({action:'approve_scale',planId:first.plan.id,...scale});
 const init=(await indoor()).candidates.filter(c=>c.original_payload.reconstructionId===first.analysis.id),oldNodes=[],oldEdges=[];
 for(const c of init.filter(c=>c.entity_kind==='NODE')){const r=await indoor({action:'review',candidateId:c.id,decision:'APPROVED'});oldNodes.push({id:r.promotedId,key:c.original_payload.localKey});}
 for(const c of init.filter(c=>c.entity_kind==='EDGE')){const r=await indoor({action:'review',candidateId:c.id,decision:'APPROVED'});oldEdges.push({id:r.promotedId,key:c.original_payload.localKey});}
 assert.ok(oldNodes.length>=2&&oldEdges.length>=1);
 const before=await publicTables(),oldGraph=buildRoutingGraph(before),route=findRoute(oldGraph,'in_'+oldNodes[0].id,'in_'+oldNodes.at(-1).id);assert.ok(route.found);
 const draft=await indoor({action:'upload_draft_and_analyze',floorId:floor.id,base64:two,confirmDuplicateSource:true});assert.equal(draft.analysis.status,'REVIEW_REQUIRED');await indoor({action:'review_redraw',reconstructionId:draft.analysis.id,decision:'APPROVED',reason});
 const rid=draft.plan.replacement.id,preview=async()=>(await call('/api/local/indoor/replacement-preview/'+rid)).j;
 const p=await preview();assert.deepEqual(p.blockers,[]);assert.equal(p.nodes.length,oldNodes.length);assert.equal(p.edges.length,oldEdges.length);
 const nodes=oldNodes.map(o=>({oldId:o.id,candidateId:p.draftNodes.find(n=>n.original_payload.localKey===o.key).id})),edges=oldEdges.map(o=>({oldId:o.id,candidateId:p.draftEdges.find(n=>n.original_payload.localKey===o.key).id}));
 const body={action:'activate_mapped_replacement',replacementId:rid,graphToken:p.graphToken,nodeMappings:nodes,edgeMappings:edges,scale,confirmObserved:true,confirmMapping:true,confirmMeasuredScale:true,reason};
 await indoor({...body,graphToken:'stale'},409);await indoor({...body,nodeMappings:nodes.slice(1)},400);await indoor({...body,confirmMeasuredScale:false},400);assert.deepEqual(await publicTables(),before);
 // Explicitly prevent silently retiring attached live device state.
 const actor=(await pool.query("select id from campus_flow.admin_principals where login_id='synthetic-admin@example.invalid'")).rows[0].id;
 const hardware=(await pool.query("insert into campus_ops.hardware(hardware_key,target_node_id,is_active) values('SYN-MIG-HW',$1,true) returning id",[oldNodes[0].id])).rows[0];
 const blocked=await preview();assert.equal(blocked.operations.hardware.length,1);await indoor({...body,graphToken:blocked.graphToken},400);assert.deepEqual(await publicTables(),before);
 await pool.query('update campus_ops.hardware set is_active=false,target_node_id=null where id=$1',[hardware.id]);
 const finalPreview=await preview();assert.deepEqual(finalPreview.blockers,[]);
 const migrated=await indoor({...body,graphToken:finalPreview.graphToken});assert.equal(migrated.state,'ACTIVATED');assert.equal(migrated.mapped.nodeMappings.length,oldNodes.length);assert.equal(migrated.mapped.edgeMappings.length,oldEdges.length);
 const next=await publicTables(),map=new Map(migrated.mapped.nodeMappings.map(m=>[m.oldId,m.newId]));assert.ok(next.indoor_nodes.filter(n=>n.floor_id===floor.id).every(n=>!oldNodes.some(o=>o.id===n.id)));
 const nr=findRoute(buildRoutingGraph(next),'in_'+map.get(oldNodes[0].id),'in_'+map.get(oldNodes.at(-1).id));assert.ok(nr.found);assert.equal(nr.distanceM,route.distanceM);
 assert.equal((await pool.query('select count(*)::int n from campus_flow.routing_nodes where id=any($1::uuid[]) and not is_active',[oldNodes.map(o=>o.id)])).rows[0].n,oldNodes.length);
 assert.equal((await pool.query('select count(*)::int n from campus_flow.routing_edges where id=any($1::uuid[]) and not is_active',[oldEdges.map(o=>o.id)])).rows[0].n,oldEdges.length);
 const audit=(await pool.query('select count(*)::int n from campus_geo.floor_replacement_migrations where replacement_id=$1',[rid])).rows[0].n;assert.equal(audit,1);
 await indoor(body,409);
 console.log(JSON.stringify({scope:'DISPOSABLE',nodes:oldNodes.length,edges:oldEdges.length,oldDistance:route.distanceM,newDistance:nr.distanceM,staleBlocked:true,dependencyBlocked:true,oldHistoryPreserved:true,atomicMappedMigration:true}));
}finally{await pool.end();}
