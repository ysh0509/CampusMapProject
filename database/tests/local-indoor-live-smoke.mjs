import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { hashPassword } from '../../server/local-admin-auth.mjs';
import { loadGraph } from '../../js/campus/graph_manager.js';
import { findPath } from '../../js/campus/pathfinder.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Explicit disposable DB required');
const pool=new Pool({host:'127.0.0.1',port:Number(process.env.LOCAL_DB_PORT||55432),database:process.env.LOCAL_DB_NAME,user:'campus_flow',password:process.env.LOCAL_DB_PASSWORD});
const root=`http://127.0.0.1:${process.env.LOCAL_VALIDATION_PORT||4174}`;
const checks=[];const mark=v=>{checks.push(v);console.log('PASS',v);};
let session,other;
async function call(path,body,expected=200,cookie=session){const headers={...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Local-Validation':'true'})};const r=await fetch(root+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();assert.equal(r.status,expected,JSON.stringify(j));return {j,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
const api='/api/local/indoor',accounts='/api/campus/admin/accounts',login='/api/campus/auth/login';
const image=await readFile(process.env.CAMPUS_TEST_PNG);const base64=image.toString('base64');
try{
 const pw='synthetic-local-only-2026';const principal=await pool.query(`insert into campus_flow.admin_principals(login_id,role,is_active) values('synthetic-admin@example.invalid','SUPER_ADMIN',true) returning id`);const actor=principal.rows[0].id;await pool.query(`insert into campus_auth.credentials(principal_id,password_hash) values($1,$2)`,[actor,await hashPassword(pw)]);
 await call(api,undefined,401,null);await call(login,{email:'synthetic-admin@example.invalid',password:'bad'},401,null);session=(await call(login,{email:'synthetic-admin@example.invalid',password:pw},200,null)).cookie;assert.ok(session);mark('database auth and session guard');
 const a=(await call(accounts)).j.accounts;assert.equal(a.length,1);assert.ok(!JSON.stringify(a).includes('password'));await call(accounts,{action:'set_active',id:actor,active:false},409);mark('account read excludes verifier; last superadmin protected');
 const created=(await call(accounts,{action:'create',email:'synthetic-reviewer@example.invalid',role:'APPROVER',password:'other-synthetic-12345'})).j.account;other=(await call(login,{email:created.email,password:'other-synthetic-12345'},200,null)).cookie;await call(accounts,undefined,403,other);await call(accounts,{action:'reset_password',id:created.id,password:'other-synthetic-reset-12345'});await call(api,undefined,401,other);mark('reviewer privilege denial and password reset revokes session');
 const building=(await call(api)).j.buildings[0];const floor=(await call(api,{action:'create_floor',buildingId:building.id,floorNumber:1,label:'SYNTHETIC TEST FLOOR'})).j.id;
 await call(api,{action:'upload_plan',floorId:floor,base64:'AAAA'},400);
 const plan=(await call(api,{action:'upload_plan',floorId:floor,base64})).j;assert.equal(plan.pixel_width,100);assert.equal(plan.pixel_height,100);assert.equal((await fetch(root+`/api/campus/floor-image/${plan.id}`)).status,404);const img=await fetch(root+`/api/local/indoor/source-image/${plan.id}`,{headers:{Cookie:session}});assert.equal(img.status,200);assert.equal(createHash('sha256').update(Buffer.from(await img.arrayBuffer())).digest('hex'),createHash('sha256').update(image).digest('hex'));mark('versioned floor and local image exact bytes');
 await call(api,{action:'approve_scale',planId:plan.id,a:[10,10],b:[10,10],metres:1},400);
 const scale=(await call(api,{action:'approve_scale',planId:plan.id,a:[10,10],b:[90,10],metres:8})).j;assert.equal(scale.pixels_per_metre,10);mark('physical scale approval and zero baseline rejection');
 const one=(await call(api,{action:'propose_node',planId:plan.id,point:[10,10],name:'SYNTHETIC A',kind:'ENTRANCE'})).j;const two=(await call(api,{action:'propose_node',planId:plan.id,point:[90,10],name:'SYNTHETIC B',kind:'ROOM_DOOR'})).j;
 await call(api,{action:'propose_node',planId:plan.id,point:[101,10],name:'bad'},400);assert.equal((await call('/api/campus/snapshot',undefined,200,null)).j.tables.indoor_nodes.length,0);mark('manual pixel candidate validation and preapproval exclusion');
 const approvedA=(await call(api,{action:'review',candidateId:one.id,decision:'APPROVED'})).j.promotedId;const approvedB=(await call(api,{action:'review',candidateId:two.id,decision:'APPROVED'})).j.promotedId;await call(api,{action:'review',candidateId:one.id,decision:'APPROVED'},409);
 const edge=(await call(api,{action:'propose_edge',fromNodeId:approvedA,toNodeId:approvedB,kind:'WALK',direction:'BIDIRECTIONAL'})).j;
 await call(api,{action:'review',candidateId:edge.id,decision:'APPROVED'});await call(api,{action:'approve_scale',planId:plan.id,a:[10,10],b:[90,10],metres:9},409);await call(api,{action:'upload_plan',floorId:floor,base64},409);mark('approved edge and scale/plan replacement blocked');
 const snap=(await call('/api/campus/snapshot',undefined,200,null)).j;assert.equal(snap.tables.indoor_nodes.length,2);assert.equal(snap.tables.indoor_edges.length,1);assert.equal(snap.tables.indoor_edges[0].distance,8);assert.equal(snap.tables.indoor_nodes.find(n=>n.id===approvedA).x,100);assert.equal(snap.tables.indoor_nodes.find(n=>n.id===approvedA).y,900);mark('pixel coordinate normalization and measured edge cost');
 assert.ok(snap.tables.outdoor_nodes.length>0,'Run outdoor smoke first');const out=snap.tables.outdoor_nodes[0].id;const transfer=(await call(api,{action:'propose_transfer',fromNodeId:out,toNodeId:approvedA,distanceM:2,name:'SYNTHETIC entrance'})).j;await call(api,{action:'review',candidateId:transfer.id,decision:'APPROVED'});
 const graph=await loadGraph((await call('/api/campus/snapshot',undefined,200,null)).j);assert.deepEqual(findPath(graph,'out_'+out,'in_'+approvedB),['out_'+out,'in_'+approvedA,'in_'+approvedB]);mark('approved indoor/outdoor transfer and real unified route');
 const audit=(await pool.query(`select count(*)::int n from campus_flow.audit_events where actor_id=$1 and action like 'LOCAL_INDOOR_REVIEW'`,[actor])).rows[0].n;assert.equal(audit,4);assert.equal((await pool.query(`select count(*)::int n from campus_flow.entrances where name='SYNTHETIC entrance'`)).rows[0].n,1);mark('reviewer bound audit and entrance relation');
 console.log(JSON.stringify({checks:checks.length,fixture:'DISPOSABLE_SYNTHETIC',indoorRouteNodes:3,authRequired:true,approvedReviews:audit}));
}finally{await pool.end();}
