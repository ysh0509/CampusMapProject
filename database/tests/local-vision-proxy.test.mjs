import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {visionProxy,validateVisionCalibration,visionSettings} from '../../server/local-vision-proxy.mjs';
const config={confidence:.4,output_width:720,output_height:480,space_width_m:12,space_height_m:8,source_points:[]};
test('allowlist, finite settings, convex clockwise points and no source URL override',()=>{
 assert.equal(visionSettings({}),null);
 assert.throws(()=>visionSettings({LOCAL_VISION_TOKEN:'short',LOCAL_VISION_PORT:'8765'}),/설정/);
 assert.throws(()=>validateVisionCalibration({...config,video_source:'http://bad.invalid'}),/형식/);
 assert.throws(()=>validateVisionCalibration({...config,confidence:Infinity}),/범위/);
 assert.throws(()=>validateVisionCalibration({...config,source_points:[[0,0],[100,100],[100,0],[0,100]]}),/사각형/);
 assert.deepEqual(validateVisionCalibration({...config,source_points:[[0,0],[100,0],[100,100],[0,100]]}).source_points,[[0,0],[100,0],[100,100],[0,100]]);
});
async function fixture(online,fn){
 const socket=createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
 const token=randomBytes(32).toString('hex'),settings={port,token},base='http://127.0.0.1:'+port;
 const child=spawn(process.env.LOCAL_FLOORPLAN_PYTHON||'python',['database/tests/spatial-service-fixture.py'],{env:{...process.env,CAMPUS_E2E_DISPOSABLE:'1',CAMPUS_VISION_FIXTURE_ONLINE:online?'1':'0',LOCAL_VISION_PORT:String(port),LOCAL_VISION_TOKEN:token},stdio:'inherit'});
 try{
  let ready=false;
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).status===401){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,50));}
  assert.ok(ready,'Python fixture did not start');await fn(settings,base);
 }finally{child.kill();if(child.exitCode===null&&child.signalCode===null)await once(child,'exit');}
}
test('real Python HTTP handler plus Node proxy: offline state, token, CORS, stale frame and wrong route',()=>fixture(false,async(settings,base)=>{
 const h=await fetch(base+'/api/health');assert.equal(h.status,401);assert.equal(h.headers.get('access-control-allow-origin'),null);
 const auth={'Authorization':'Bearer '+settings.token};
 assert.equal((await fetch(base+'/api/health',{headers:{...auth,Origin:'https://external.invalid'}})).status,403);
 assert.equal((await fetch(base+'/api/health',{headers:auth,method:'OPTIONS'})).status,403);
 const result=await visionProxy('GET','/api/local/vision/health',undefined,settings);
 assert.equal(result.data.camera_online,false);assert.equal(result.data.people_count,null);assert.equal(result.data.fps,null);assert.deepEqual(result.data.frame_size,[0,0]);
 assert.equal(JSON.stringify(result).includes('never-exposed'),false);
 await assert.rejects(visionProxy('GET','/api/local/vision/source',undefined,settings),e=>e.statusCode===409);
 await assert.rejects(visionProxy('GET','/api/local/vision/health',undefined,null),e=>e.statusCode===503);
 await assert.rejects(visionProxy('GET','/api/local/vision/http://example.invalid',undefined,settings),e=>e.statusCode===404);
 await assert.rejects(visionProxy('POST','/api/local/vision/calibration',{...config,source_points:[[0,0],[100,0],[100,100],[0,100]]},settings),e=>e.statusCode===409);
}));
test('actual synthetic JPEG and calibrated preview data via approved paths only',()=>fixture(true,async(settings,base)=>{
 const data=(await visionProxy('GET','/api/local/vision/health',undefined,settings)).data;assert.equal(data.camera_online,true);assert.equal(data.people_count,3);assert.equal(data.fps,9.5);
 for(const view of ['source','topview']){const frame=await visionProxy('GET','/api/local/vision/'+view,undefined,settings);assert.equal(frame.kind,'jpeg');assert.ok(frame.data.length>100);assert.equal(frame.data[0],255);}
 await assert.rejects(visionProxy('POST','/api/local/vision/calibration',{...config,source_points:[[0,0],[700,0],[700,100],[0,100]]},settings),e=>e.statusCode===400);
 const result=await visionProxy('POST','/api/local/vision/calibration',{...config,source_points:[[0,0],[100,0],[100,100],[0,100]]},settings);assert.equal(result.data.calibrated,true);
 const raw=await fetch(base+'/api/config',{method:'PUT',headers:{Authorization:'Bearer '+settings.token,'Content-Type':'application/json'},body:JSON.stringify({...config,video_source:'http://bad.invalid'})});assert.equal(raw.status,400);
}));
