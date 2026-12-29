import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
assert.equal(process.env.CAMPUS_E2E_DISPOSABLE,'1');
assert.match(process.env.LOCAL_DB_NAME,/^campus_e2e_/);
const base='http://127.0.0.1:'+(process.env.LOCAL_VALIDATION_PORT||4174),api='/api/local/operations';
const labels=[];
const pass=x=>{labels.push(x);console.log('PASS',x);};
const call=(url,opts={})=>fetch(base+url,opts);
const legacy={
 'admin_dashboard':'/html/admin/local/admin_dashboard.html',
 'admin_firmwareupdate':'/html/admin/local/admin_firmware.html',
 'admin_hardware_mgmt':'/html/admin/local/local_operations.html?view=hardware',
 'admin_camera_map':'/html/admin/local/local_operations.html?view=camera',
 'admin_vision_control':'/html/admin/local/local_operations.html?view=vision',
 'admin_device_log':'/html/admin/local/local_operations.html?view=logs',
 'admin_occupancy':'/html/admin/local/local_operations.html?view=occupancy'
};
for(const [name,target] of Object.entries(legacy)){
 const r=await call('/html/admin/'+name+'.html',{redirect:'manual'});assert.equal(r.status,302);assert.equal(r.headers.get('location'),target);
 const dest=await call(target);assert.equal(dest.status,200);assert.match(dest.headers.get('content-security-policy'),/script-src 'self';/);assert.doesNotMatch(dest.headers.get('content-security-policy'),/unsafe-inline/);
}
pass('7 legacy routes retain purpose and local strict CSP');
const runtime=await (await call('/api/campus/runtime')).json();assert.equal(runtime.database,'READY');assert.equal(runtime.administrator,'READY');pass('actual runtime readiness');
assert.equal((await call(api)).status,401);
assert.equal((await call('/api/local/tables/audit_events')).status,401);
const login=await call('/api/campus/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'synthetic-admin@example.invalid',password:'synthetic-local-only-2026'})});
assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];assert.ok(cookie);
const headers={cookie,'content-type':'application/json','X-Local-Validation':'true'};
const snapshot=await (await call('/api/campus/snapshot')).json();assert.equal(snapshot.source,'LOCAL_POSTGRESQL');assert.ok(snapshot.tables.buildings.length>0);
const overview=await (await call(api,{headers})).json();assert.equal(overview.deviceTransport,'NOT_CONNECTED');assert.equal(overview.routingCongestion,'REVIEW_REQUIRED');
pass('session guard and local data provenance');
const bytes=Buffer.from('ADMIN HTTP RECOVERY SYNTHETIC FIXTURE ONLY'),sha256=createHash('sha256').update(bytes).digest('hex'),payload={action:'stage_firmware',version:'recovery-http-'+Date.now(),description:'test synthetic only',sha256,base64:bytes.toString('base64')};
const stage=(body,h=headers)=>call(api,{method:'POST',headers:h,body:JSON.stringify(body)});
assert.equal((await stage(payload,{cookie,'content-type':'application/json'})).status,403);
assert.equal((await stage({...payload,sha256:'0'.repeat(64)})).status,409);
const upload=await stage(payload);assert.equal(upload.status,200);
const row=await upload.json();assert.equal(row.state,'STAGED');assert.equal(row.sha256,sha256);assert.equal(Number(row.size_bytes),bytes.length);assert.deepEqual(await readFile(path.join(process.env.LOCAL_MEDIA_DIRECTORY,'firmware',sha256+'.bin')),bytes);
assert.equal((await call('/assets/firmware/'+sha256+'.bin')).status,404);
pass('firmware is SHA-256-verified private local staging; auth and confirmation enforced');
const ops=await (await call(api,{headers})).json();assert.ok(ops.firmware.some(f=>f.id===row.id&&f.sha256===sha256&&f.state==='STAGED'));
const audit=await (await call('/api/local/tables/audit_events?limit=100',{headers})).json();assert.ok(audit.rows.some(x=>x.action==='LOCAL_OPS_STAGE_FIRMWARE'&&x.target_id===row.id&&x.occurred_at));
pass('firmware and immutable audit record retrievable');
const logout=await call('/api/campus/auth/logout',{method:'POST',headers,body:'{}'});assert.equal(logout.status,200);assert.equal((await call(api,{headers})).status,401);
pass('logout revokes access');
console.log(JSON.stringify({checks:labels.length,fixture:'DISPOSABLE_SYNTHETIC',counts:Object.fromEntries(Object.entries(snapshot.tables).map(([k,v])=>[k,v.length])),deviceTransport:ops.deviceTransport,artifactState:row.state}));
