/* Fresh synthetic integration runner: never receives an existing database name.
 * A PostgreSQL/PostGIS test server must be available on 127.0.0.1:55432.
 * The role needs CREATEDB and extension permissions. No database is removed. */
import {spawn} from 'node:child_process';
import {readdir,mkdtemp} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:net';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'../..');
const httpOnly=process.argv[3]==='--http-only';
if(process.argv[2]!=='--create-disposable'||process.argv.length!==(httpOnly?4:3))throw Error('Usage: node database/tests/run-disposable-e2e.mjs --create-disposable [--http-only]');
if(process.env.LOCAL_DB_NAME||process.env.LOCAL_DB_HOST&&!['127.0.0.1','localhost'].includes(process.env.LOCAL_DB_HOST)||process.env.LOCAL_DB_PORT&&process.env.LOCAL_DB_PORT!=='55432'||process.env.LOCAL_DB_USER&&process.env.LOCAL_DB_USER!=='campus_flow')throw Error('Runner only accepts a separate loopback fixture server and creates an unused database name. Unset LOCAL_DB_NAME.');
for(const port of [4174,4175]){const check=createServer();await new Promise((resolve,reject)=>{check.once('error',reject);check.listen(port,'127.0.0.1',()=>check.close(resolve));});}
const database='campus_e2e_'+randomBytes(6).toString('hex'),media=await mkdtemp(path.join(tmpdir(),'campus-e2e-'));
const fixture=name=>path.join(root,'database/tests/fixtures',name);
const env={...process.env,PGPASSWORD:process.env.LOCAL_DB_PASSWORD??process.env.PGPASSWORD??'',LOCAL_DB_NAME:database,LOCAL_DB_USER:'campus_flow',LOCAL_DB_HOST:'127.0.0.1',LOCAL_DB_PORT:'55432',LOCAL_VALIDATION_HOST:'127.0.0.1',LOCAL_VALIDATION_PORT:'4174',LOCAL_MEDIA_DIRECTORY:media,CAMPUS_E2E_DISPOSABLE:'1',CAMPUS_TEST_PNG:fixture('synthetic-plan.png'),CAMPUS_TEST_PNG2:fixture('synthetic-plan2.png'),CAMPUS_AUTO_PLAN_PNG:fixture('room-access-plan-0.png'),CAMPUS_FACILITY_PLAN_FILE:fixture('room-access-facility.png'),CAMPUS_PDF_PLAN_FILE:fixture('synthetic-floorplan.pdf'),CAMPUS_EXPECT_SURVEY:'1',CAMPUS_EXPECT_HYBRID_BROWSER:'1',CAMPUS_EXPECT_HYBRID:'1',CAMPUS_EXPECT_ACCESS:'1',CAMPUS_EXPECT_ROOMS:'1',CAMPUS_QUALITY_FIXTURE_FILES:fixture('synthetic-plan.png')};
for(let i=1;i<=3;i++){env['CAMPUS_MIGRATION_PNG'+i]=fixture('synthetic-migration-'+i+'.png');env['CAMPUS_FEATURE_MIGRATION_PNG'+i]=fixture('feature-mig-'+i+'.png');}
// Public reproducibility runner never imports private images or overrides source/login defaults.
delete env.CAMPUS_PRIVATE_PLAN_FILES;delete env.LOCAL_ADMIN_EMAIL;delete env.LOCAL_ADMIN_PASSWORD_HASH;delete env.LOCAL_VISION_TOKEN;delete env.LOCAL_VISION_PORT;delete env.LOCAL_VISION_SOURCE;delete env.LOCAL_VISION_CONFIG;
const psql=process.env.CAMPUS_PSQL||'psql',python=process.env.LOCAL_FLOORPLAN_PYTHON||'python';
function launch(cmd,args,extraEnv={}){return spawn(cmd,args,{cwd:root,env:{...env,...extraEnv},stdio:'inherit',windowsHide:true});}
function wait(child){return new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code,signal)=>code===0?resolve():reject(Error('Process exited '+code+' '+(signal||''))));});}
const run=(cmd,args,extra)=>wait(launch(cmd,args,extra));
const sql=(db,args)=>run(psql,['-h','127.0.0.1','-p','55432','-U','campus_flow','-d',db,'-v','ON_ERROR_STOP=1',...args]);
const node=script=>run(process.execPath,['database/tests/'+script]);
const skippedBrowsers=[];
const browser=script=>{if(httpOnly){skippedBrowsers.push(script);console.log('SKIP browser (explicit --http-only):',script);return Promise.resolve();}return run(python,['database/tests/'+script]);};
const staticRoot=path.join(media,'static-host');
let server=null,visionFixture=null;
async function startVisionFixture(){
 const probe=createServer();await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});env.LOCAL_VISION_PORT=String(probe.address().port);await new Promise(r=>probe.close(r));env.LOCAL_VISION_TOKEN=randomBytes(32).toString('base64url');
 visionFixture=launch(python,['database/tests/spatial-service-fixture.py'],{CAMPUS_VISION_FIXTURE_ONLINE:'1'});let ready=false;for(let i=0;i<100;i++){if(visionFixture.exitCode!==null)throw Error('Synthetic spatial service exited');try{if((await fetch('http://127.0.0.1:'+env.LOCAL_VISION_PORT+'/api/health')).status===401){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready,'Synthetic spatial service not ready');
}
async function stopVisionFixture(){if(!visionFixture)return;const child=visionFixture;visionFixture=null;if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}delete env.LOCAL_VISION_PORT;delete env.LOCAL_VISION_TOKEN;}
async function start(mode){server=launch(process.execPath,['server/local-validation-server.mjs'],{LOCAL_ADMIN_AUTH:mode});let exited=false;server.once('exit',()=>{exited=true;});server.once('error',()=>{exited=true;});for(let i=0;i<100;i++){if(exited)throw Error('Local server exited');try{if((await fetch('http://127.0.0.1:4174/api/campus/snapshot')).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('Local server not ready');}
async function stop(){if(!server)return;const child=server;server=null;if(child.exitCode!==null)return;const done=new Promise(r=>child.once('exit',r));child.kill();await done;}
console.log('Creating fresh disposable database:',database,'media:',media);
try{
 await sql('postgres',['-c','CREATE DATABASE '+database]);
 for(const file of (await readdir(path.join(root,'database/schema'))).filter(x=>x.endsWith('.sql')).sort())await sql(database,['-f','database/schema/'+file]);
 await sql(database,['-f','database/tests/phase1-integration.sql']);
 await run(process.execPath,['scripts/export-static-map.mjs',path.join(staticRoot,'review')]);
 await start('validation');await node('local-campus-live-smoke.mjs');await stop();
 await startVisionFixture();await start('required');assert.equal((await fetch('http://127.0.0.1:4174/api/local/indoor')).status,401);
 await node('local-indoor-live-smoke.mjs');await node('local-operations-live-smoke.mjs');await node('local-admin-recovery-http-smoke.mjs');await node('local-spatial-admin-http-smoke.mjs');await browser('local-campus-browser-smoke.py');await browser('local-admin-recovery-browser-smoke.py');await browser('local-spatial-admin-browser-smoke.py');
 for(const script of ['local-vertical-dynamic-live-smoke.mjs','local-floor-reconstruction-live-smoke.mjs','floor-replacement-live-smoke.mjs','floor-mapped-migration-live-smoke.mjs','floor-atomic-migration-browser-smoke.py','outdoor-walkable-area-live-smoke.mjs','outdoor-walkable-browser-smoke.py','hybrid-area-browser-smoke.py','campus-space-floor-preview-browser-smoke.py','station-approach-live-smoke.mjs','station-approach-extension-live-smoke.mjs','floor-connector-migration-live-smoke.mjs','floor-connector-migration-browser-smoke.py','floor-feature-migration-live-smoke.mjs','floor-feature-migration-browser-smoke.py','floor-area-migration-live-smoke.mjs','floor-area-migration-browser-smoke.py','floor-operations-migration-live-smoke.mjs','floor-concurrent-migration-live-smoke.mjs','floor-operations-migration-browser-smoke.py'])await (script.endsWith('.py')?browser:node)(script);
 await browser('static-map-admin-browser-smoke.py');await stop();await stopVisionFixture();
 await run(process.execPath,['scripts/export-static-map.mjs',path.join(staticRoot,'fixture')]);
 const http=launch(python,['-m','http.server','4175','--bind','127.0.0.1','--directory',staticRoot]);
 try{let ready=false;for(let i=0;i<100;i++){try{if((await fetch('http://127.0.0.1:4175/fixture/')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready,'Static host not ready');await browser('static-map-browser-smoke.py');}
 finally{const done=new Promise(r=>http.once('exit',r));if(http.exitCode===null){http.kill();await done;}}
 await node('static-map-release-live-smoke.mjs');
 console.log(httpOnly?'PASS disposable HTTP/database suite (browser checks explicitly not run)':'PASS disposable end-to-end suite','database retained for inspection:',database,'skippedBrowsers',JSON.stringify(skippedBrowsers));
}finally{await stop();await stopVisionFixture();}
