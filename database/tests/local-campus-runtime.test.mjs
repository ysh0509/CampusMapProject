import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { projectSnapshot, makeSnapshotReader, PUBLIC_SNAPSHOT_SQL } from '../../server/campus-public-data.mjs';
import { hashPassword, makeLocalAdminAuth, resolveLocalAuthMode } from '../../server/local-admin-auth.mjs';
import { loadGraph } from '../../js/campus/graph_manager.js';
import { findPath } from '../../js/campus/pathfinder.js';
const raw={buildings:[{id:'b',name:'Building'}],floors:[{id:'f',building_id:'b',floor_number:1,plan_id:'plan',object_key:'floor.png'}],nodes:[{id:'out-1',scope:'OUTDOOR',x:127,y:37,name:'A',kind:'WAYPOINT'},{id:'out-2',scope:'OUTDOOR',x:127.001,y:37,name:'B',kind:'WAYPOINT'},{id:'in-1',scope:'INDOOR',x:200,y:400,building_id:'b',floor_id:'f',kind:'ROOM_DOOR'}],edges:[{id:'e',scope:'OUTDOOR',from_node_id:'out-1',to_node_id:'out-2',direction:'BIDIRECTIONAL',distance_m:90,coordinates:[[127,37],[127.001,37]],kind:'WALK'},{id:'t',scope:'TRANSFER',from_scope:'INDOOR',to_scope:'OUTDOOR',from_node_id:'in-1',to_node_id:'out-1',direction:'FORWARD',distance_m:12,kind:'TRANSFER'}]};
test('public projection preserves UUIDs, WGS84 order, direction and transfer cost',async()=>{
 const snap=projectSnapshot(raw);assert.equal(snap.source,'LOCAL_POSTGRESQL');assert.equal(snap.dynamicState,'LOCAL_REVIEWED_ONLY');
 assert.deepEqual(snap.tables.outdoor_edges[0].path_points,[[37,127],[37,127.001]]);assert.equal(snap.tables.transfer_edges[0].cost,12);assert.equal(snap.tables.floors[0].map_image_url,null);const derived=structuredClone(raw);derived.floors[0].reconstruction_id='redraw';assert.equal(projectSnapshot(derived).tables.floors[0].map_image_url,'/api/campus/floor-redraw/redraw');
 const graph=await loadGraph(snap);assert.deepEqual(findPath(graph,'in_in-1','out_out-2'),['in_in-1','out_out-1','out_out-2']);assert.equal(findPath(graph,'out_out-2','in_in-1')?.length??0,0);assert.equal(graph.edgeMap.get('in_in-1-out_out-1').distance,12);
});
test('only approved active walkable graph rows enter one MVCC snapshot',()=>{
 assert.match(PUBLIC_SNAPSHOT_SQL,/n\.is_active and n\.approved_at is not null/);assert.match(PUBLIC_SNAPSHOT_SQL,/e\.is_active and e\.walkable and e\.approved_at is not null/);assert.match(PUBLIC_SNAPSHOT_SQL,/join nodes a .*join nodes b/);assert.match(PUBLIC_SNAPSHOT_SQL,/FLOOR_IMAGE/);assert.ok(!PUBLIC_SNAPSHOT_SQL.includes('select *'));
 const copy=structuredClone(raw);copy.floors[0].object_key='../../secret.png';assert.equal(projectSnapshot(copy).tables.floors[0].map_image_url,null);
});
test('simultaneous snapshot requests coalesce, TTL expires, invalidation and errors do not preserve stale value',async()=>{
 let calls=0,now=0,failing=false;const pool={query:async()=>{calls++;if(failing)throw Error('offline');return {rows:[{snapshot:raw}]};}};
 const reader=makeSnapshotReader(pool,{now:()=>now});const values=await Promise.all(Array.from({length:20},()=>reader.read()));assert.equal(calls,1);assert.equal(new Set(values.map(v=>v.etag)).size,1);now=501;await reader.read();assert.equal(calls,2);reader.invalidate();await reader.read();assert.equal(calls,3);failing=true;reader.invalidate();await assert.rejects(reader.read(),/offline/);failing=false;await reader.read();assert.equal(calls,5);
});
test('invalidation during request does not cache an earlier response',async()=>{
 let resolve;let calls=0;const pool={query:()=>{calls++;return calls===1?new Promise(r=>{resolve=r;}):Promise.resolve({rows:[{snapshot:raw}]});}};const reader=makeSnapshotReader(pool);const first=reader.read();reader.invalidate();const fresh=await reader.read();resolve({rows:[{snapshot:{...raw,buildings:[]}}]});await first;assert.equal((await reader.read()).etag,fresh.etag);assert.equal(calls,2);
});
test('local sessions require configured password hash, current DB principal and logout',async()=>{
 const hash=await hashPassword('secure-test-12345');let active=true;let cookie;const pool={query:async()=>({rows:active?[{id:'principal',email:'local@test',role:'SUPER_ADMIN'}]:[]})};
 const auth=makeLocalAdminAuth(pool,{email:'local@test',hash});const res={setHeader:(_,v)=>{cookie=v;}};const req={headers:{}};
 await assert.rejects(auth.login(req,res,{email:'local@test',password:'wrong'}),/로그인 정보/);assert.equal((await auth.login(req,res,{email:'local@test',password:'secure-test-12345'})).id,'principal');assert.match(cookie,/HttpOnly; SameSite=Strict/);
 req.headers.cookie=cookie.split(';')[0];assert.equal((await auth.getUser(req)).role,'superadmin');active=false;assert.equal(await auth.getUser(req),null);active=true;assert.equal(await auth.getUser(req),null);await auth.login(req,res,{email:'local@test',password:'secure-test-12345'});req.headers.cookie=cookie.split(';')[0];auth.revoke(req,res);assert.equal(await auth.getUser(req),null);
});
test('runtime source contains no hosted SDK, credentials or URL',async()=>{
 async function walk(path){const entries=await readdir(path,{withFileTypes:true});return (await Promise.all(entries.map(e=>e.isDirectory()?walk(`${path}/${e.name}`):`${path}/${e.name}`))).flat();}
 for(const path of [...await walk('html'),...await walk('js'),...await walk('mobile'),'index.html'])if(/\.(?:html|js)$/.test(path)){const source=await readFile(path,'utf8');assert.doesNotMatch(source,/supabase\.co|@supabase\/|SUPABASE_(?:URL|ANON_KEY)|createClient\(SUPABASE/i,path);}
 const server=await readFile('server/local-validation-server.mjs','utf8');assert.match(server,/Same origin required/);assert.match(server,/Loopback host required/);assert.doesNotMatch(server,/Access-Control-Allow-Origin/);
});

test('revision probe avoids full reconstruction while time-valid; version and expiry force fresh snapshot', async()=>{
 let now=0,revision='1',full=0,probes=0;const pool={query:async sql=>{if(sql.startsWith('select version')){probes++;return {rows:[{revision}]};}full++;return {rows:[{snapshot:raw,revision,next_expiry:1200}]};}};
 const r=makeSnapshotReader(pool,{ttlMs:500,now:()=>now,checkRevision:true});await r.read();now=501;await r.read();assert.equal(full,1);assert.equal(probes,1);revision='2';now=1002;await r.read();assert.equal(full,2);now=1600;await r.read();assert.equal(full,3);
});

test('offline backup staging rejects credentials, duplicate IDs and unknown tables',async()=>{
 const {inspectBackup}=await import('../../scripts/legacy-backup-stage.mjs');const bytes=v=>Buffer.from(JSON.stringify({format:'campus-legacy-v1',tables:v}));const result=inspectBackup(bytes({outdoor_nodes:[{id:1,lat:37,lng:127}],indoor_nodes:[{id:1,x:10,y:20}]}));assert.equal(result.records.length,2);assert.equal(result.migrationReady,false);assert.equal(result.status,'STAGED_ONLY');assert.throws(()=>inspectBackup(bytes({outdoor_nodes:[{id:1,token:'secret'}]})),/credential/);assert.throws(()=>inspectBackup(bytes({outdoor_nodes:[{id:1},{id:1}]})),/Duplicate/);assert.throws(()=>inspectBackup(bytes({admin_users:[]})),/Unsupported/);
});

test('normal local server defaults to authenticated DB mode; synthetic bypass needs explicit disposable scope',()=>{assert.deepEqual(resolveLocalAuthMode({}),{databaseAuth:true});assert.deepEqual(resolveLocalAuthMode({LOCAL_ADMIN_AUTH:'required'}),{databaseAuth:true});for(const env of [{LOCAL_ADMIN_AUTH:'off'},{LOCAL_ADMIN_AUTH:'validation'},{LOCAL_ADMIN_AUTH:'validation',CAMPUS_E2E_DISPOSABLE:'1',LOCAL_DB_NAME:'campus_flow'},{LOCAL_ADMIN_AUTH:'environment'}])assert.throws(()=>resolveLocalAuthMode(env));assert.deepEqual(resolveLocalAuthMode({LOCAL_ADMIN_AUTH:'validation',CAMPUS_E2E_DISPOSABLE:'1',LOCAL_DB_NAME:'campus_e2e_full53'}),{databaseAuth:false,email:null,hash:null});});
