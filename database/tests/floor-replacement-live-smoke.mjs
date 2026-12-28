import assert from 'node:assert/strict';import {Pool} from 'pg';import {readFile} from 'node:fs/promises';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable fixture only');
const pool=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME}),root='http://127.0.0.1:4174',api='/api/local/indoor';let cookie;
async function call(url,body,expected=200){const r=await fetch(root+url,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Local-Validation':'true'})},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();assert.equal(r.status,expected,JSON.stringify(j));return {j,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
const indoor=(body,code)=>call(api,body,code).then(r=>r.j);
const snapshot=()=>call('/api/campus/snapshot').then(r=>r.j.tables);
const base64=async p=>(await readFile(p)).toString('base64');
const reason='DISPOSABLE SYNTHETIC floor replacement review';
try{
 cookie=(await call('/api/campus/auth/login',{email:'synthetic-admin@example.invalid',password:'synthetic-local-only-2026'})).cookie;
 const state=await indoor(),active=state.nodes.find(n=>n.scope==='INDOOR'&&n.reconstruction_id),old=state.plans.find(p=>p.id===active.plan_id&&p.is_current);assert.ok(old);
 const raw=await base64(process.env.CAMPUS_FACILITY_PLAN_FILE);
 const baseline=await snapshot();
 const staged=await indoor({action:'upload_draft_and_analyze',floorId:active.floor_id,base64:raw,confirmDuplicateSource:true});assert.equal(staged.plan.is_current,false);assert.equal(staged.plan.replacement.prior_plan_id,old.id);assert.equal(staged.analysis.status,'REVIEW_REQUIRED');assert.deepEqual(await snapshot(),baseline);
 const replacementId=staged.plan.replacement.id;
 const current=await indoor();assert.equal(current.plans.find(p=>p.id===old.id).is_current,true);assert.ok(current.replacements.find(r=>r.id===replacementId).active_nodes>0);
 await indoor({action:'upload_draft_and_analyze',floorId:active.floor_id,base64:await base64(process.env.CAMPUS_PDF_PLAN_FILE),pageNumber:2,confirmDuplicateSource:true},409);
 const reviewed=await indoor({action:'review_redraw',reconstructionId:staged.analysis.id,decision:'APPROVED',reason});assert.equal(reviewed.replacementState,'REVIEWED');assert.equal(reviewed.publicActivation,false);
 assert.equal((await fetch(root+'/api/campus/floor-redraw/'+staged.analysis.id)).status,404);
 assert.deepEqual(await snapshot(),baseline);
 const candidate=(await indoor()).candidates.find(c=>c.original_payload.reconstructionId===staged.analysis.id&&c.entity_kind==='NODE');assert.ok(candidate);await indoor({action:'review',candidateId:candidate.id,decision:'APPROVED'},409);
 await indoor({action:'activate_replacement',replacementId,confirmObserved:true,reason},409);assert.deepEqual(await snapshot(),baseline);
 await indoor({action:'cancel_replacement',replacementId,confirmObserved:true,reason});assert.deepEqual(await snapshot(),baseline);
 assert.equal((await pool.query('select state from campus_geo.floor_plan_replacements where id=$1',[replacementId])).rows[0].state,'CANCELLED');
 const building=state.buildings.find(b=>b.id!==state.floors.find(f=>f.id===active.floor_id).building_id);
 const emptyFloor=await indoor({action:'create_floor',buildingId:building.id,floorKey:'REPL1',label:'SYNTHETIC REPLACEABLE EMPTY FLOOR'});
 const initial=await indoor({action:'upload_and_analyze',floorId:emptyFloor.id,base64:await base64(process.env.CAMPUS_AUTO_PLAN_PNG),confirmDuplicateSource:true});assert.equal(initial.analysis.status,'REVIEW_REQUIRED');
 await indoor({action:'review_redraw',reconstructionId:initial.analysis.id,decision:'APPROVED',reason});
 let before=await snapshot();assert.equal(before.floors.find(f=>f.id===emptyFloor.id).reconstruction_id,initial.analysis.id);assert.ok(!before.indoor_nodes.some(n=>n.floor_id===emptyFloor.id));
 const draft=await indoor({action:'upload_draft_and_analyze',floorId:emptyFloor.id,base64:raw,confirmDuplicateSource:true});assert.equal(draft.analysis.status,'REVIEW_REQUIRED');assert.deepEqual(await snapshot(),before);
 await indoor({action:'review_redraw',reconstructionId:draft.analysis.id,decision:'APPROVED',reason});assert.deepEqual(await snapshot(),before);
 const switched=await indoor({action:'activate_replacement',replacementId:draft.plan.replacement.id,confirmObserved:true,reason});assert.equal(switched.state,'ACTIVATED');
 const after=await snapshot();assert.equal(after.floors.find(f=>f.id===emptyFloor.id).reconstruction_id,draft.analysis.id);assert.ok(!after.indoor_nodes.some(n=>n.floor_id===emptyFloor.id));
 assert.equal((await fetch(root+'/api/campus/floor-redraw/'+initial.analysis.id)).status,404);
 assert.equal((await fetch(root+'/api/campus/floor-redraw/'+draft.analysis.id)).status,200);
 const prior=(await pool.query('select p.is_current,r.is_active,r.status from campus_flow.floor_plans p join campus_geo.floor_reconstructions r on r.source_plan_id=p.id where p.id=$1',[initial.plan.id])).rows[0];assert.deepEqual(prior,{is_current:false,is_active:false,status:'APPROVED'});
 await indoor({action:'activate_replacement',replacementId:draft.plan.replacement.id,confirmObserved:true,reason},409);
 console.log(JSON.stringify({scope:'DISPOSABLE',activeGraphPreserved:true,activeGraphSwitchDenied:true,duplicatePendingDenied:true,draftCandidateApprovalDenied:true,cancelPreservesGraph:true,emptyGraphAtomicActivation:true,priorImmutable:true}));
}finally{await pool.end();}
