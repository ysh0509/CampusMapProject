// Verify a downloaded checkout with no PostgreSQL server, and raw static HTTP
// hosting under a project path. All services are disposable and loopback only.
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {loadCampusSnapshot,loadPublicCampusSnapshot,referenceOnlySnapshot} from '../../js/campus/local-data.js';
import {loadReferenceContextData} from '../../js/campus/runtime-mode.js';
const root=path.resolve(import.meta.dirname,'../..');
const httpFetch=globalThis.fetch;
const listen=server=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port));});
const close=server=>new Promise(resolve=>server.close(resolve));
const probe=createServer();const port=await listen(probe);await close(probe);
const base=`http://127.0.0.1:${port}`;
const env={...process.env,LOCAL_DB_HOST:'127.0.0.1',LOCAL_DB_PORT:'1',LOCAL_DB_NAME:'campus_no_db_fixture',LOCAL_DB_USER:'campus_flow',LOCAL_VALIDATION_HOST:'127.0.0.1',LOCAL_VALIDATION_PORT:String(port),LOCAL_ADMIN_AUTH:'required'};delete env.LOCAL_DB_PASSWORD;delete env.LOCAL_ADMIN_EMAIL;delete env.LOCAL_ADMIN_PASSWORD_HASH;
const server=spawn(process.execPath,['server/local-validation-server.mjs'],{cwd:root,env,stdio:'ignore'});
const done=new Promise(resolve=>server.once('exit',resolve));let staticHost;
function adapter(origin,prefix='') {return (url,opts)=>{const s=String(url);if(s.startsWith('file:')){const relative=path.relative(root,fileURLToPath(s));return httpFetch(origin+prefix+'/'+relative.replaceAll(path.sep,'/'),opts);}return httpFetch(origin+s,opts);};}
try{
 let ready=false;for(let i=0;i<80;i++){if(server.exitCode!==null)throw Error('fixture server exited');try{if((await httpFetch(base+'/')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready);
 const runtime=await (await httpFetch(base+'/api/campus/runtime')).json();assert.equal(runtime.database,'SETUP_REQUIRED');assert.equal(runtime.administrator,'UNKNOWN');
 const missing=await httpFetch(base+'/api/campus/snapshot');assert.equal(missing.status,503);assert.equal((await httpFetch(base+'/api/campus/context')).status,200);assert.equal((await httpFetch(base+'/api/local/overview')).status,401);
 globalThis.fetch=adapter(base);assert.equal(await loadPublicCampusSnapshot({force:true}),referenceOnlySnapshot);await assert.rejects(loadCampusSnapshot(),/503/);assert.equal((await loadReferenceContextData()).routingEligible,false);
 // Public prefix hosting has no API; the exact same checked-in reference asset
 // must load without opening a database or hiding a failed integrity check.
 staticHost=createServer(async(req,res)=>{try{const u=new URL(req.url,'http://127.0.0.1'),prefix='/campus/';if(!u.pathname.startsWith(prefix))throw Error('not found');const rel=u.pathname.slice(prefix.length);if(!/^(?:assets|css|js|html|mobile)\/[a-zA-Z0-9_./-]+$/.test(rel)||rel.split('/').includes('..'))throw Error('not found');const body=await readFile(path.join(root,rel));res.writeHead(200,{'Content-Type':rel.endsWith('.json')?'application/json':'text/plain'});res.end(body);}catch{res.writeHead(404);res.end('not found');}});
 const staticPort=await listen(staticHost),origin=`http://127.0.0.1:${staticPort}`;
 for(const file of ['html/campus/map_outdoor.html','html/campus/map_indoor.html','html/campus/navigate.html','mobile/mobile.html']){
  const url=origin+'/campus/'+file,html=await (await httpFetch(url)).text();for(const m of html.matchAll(/(?:href|src)="([^"#]+)"/g)){const ref=m[1];if(/^(?:https?:|data:)/.test(ref)||ref.endsWith('/'))continue;const target=new URL(ref,url);if(target.origin===origin&&target.pathname.endsWith('.html'))continue;assert.ok(target.pathname.startsWith('/campus/'),target.href);assert.equal((await httpFetch(target)).status,200,target.href);}
 }
 globalThis.fetch=adapter(origin,'/campus');assert.equal(await loadPublicCampusSnapshot({force:true}),referenceOnlySnapshot);const ctx=await loadReferenceContextData();assert.equal(ctx.routingEligible,false);assert.ok(ctx.footprints.length>20);assert.equal(referenceOnlySnapshot.tables.outdoor_edges.length,0);
 console.log(JSON.stringify({noDatabaseRuntime:runtime.database,strictSnapshotStatus:503,unauthenticatedAdmin:401,referenceFootprints:ctx.footprints.length,referencePaths:ctx.paths.length,staticPrefixAssets:true,approvedRoutesWithoutDB:0,externalRequests:0,scope:'Actual loopback HTTP and public reference fallback, no rendered DOM or operating data'}));
}finally{globalThis.fetch=httpFetch;if(staticHost)await close(staticHost);server.kill();await done;}
