/** Fixed loopback, bounded same-origin spatial preview. No arbitrary proxy URL. */
import {request as httpRequest} from 'node:http';
const fail=(message,statusCode=400)=>Object.assign(Error(message),{statusCode});
const finite=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const configKeys=['confidence','output_width','output_height','space_width_m','space_height_m','source_points'];
export function validateVisionCalibration(value){
 if(!value||typeof value!=='object'||Object.keys(value).length!==configKeys.length||!configKeys.every(k=>Object.hasOwn(value,k)))throw fail('보정 요청 형식 오류');
 if(!finite(value.confidence,.05,1)||!Number.isInteger(value.output_width)||!finite(value.output_width,320,1920)||!Number.isInteger(value.output_height)||!finite(value.output_height,240,1080)||!finite(value.space_width_m,.01,10000)||!finite(value.space_height_m,.01,10000))throw fail('보정 설정 범위 오류');
 const p=value.source_points;
 if(!Array.isArray(p)||![0,4].includes(p.length)||p.some(a=>!Array.isArray(a)||a.length!==2||!a.every(x=>finite(x,0,16384))))throw fail('4개 보정점 또는 초기화가 필요합니다.');
 if(p.length===4){const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]);if(p.some((v,i)=>cross(v,p[(i+1)%4],p[(i+2)%4])<=1))throw fail('보정점은 좌상단부터 시계방향의 볼록 사각형이어야 합니다.');}
 return Object.fromEntries(configKeys.map(k=>[k,value[k]]));
}
export function visionSettings(env=process.env){
 const token=env.LOCAL_VISION_TOKEN,port=env.LOCAL_VISION_PORT;
 if(!token&&!port)return null;
 if(!/^[A-Za-z0-9_-]{32,256}$/.test(token||'')||!/^\d{1,5}$/.test(port||'')||Number(port)<1024||Number(port)>65535)throw fail('로컬 공간분석 연결 설정을 확인하세요.',503);
 return {port:Number(port),token};
}
const routes=new Map([['GET /api/local/vision/health',['GET','/api/health','json']],['POST /api/local/vision/calibration',['PUT','/api/config','json']],['GET /api/local/vision/source',['GET','/frame/source','jpeg']],['GET /api/local/vision/topview',['GET','/frame/topview','jpeg']]]);
let active=0;
export async function visionProxy(method,path,value,settings=visionSettings()){
 const route=routes.get(method+' '+path);if(!route)throw fail('지원하지 않는 공간분석 경로',404);
 if(!settings)throw fail('공간분석 서비스 미연결: 운영자가 로컬 연결을 구성해야 합니다.',503);
 const [verb,target,kind]=route;
 const body=verb==='PUT'?Buffer.from(JSON.stringify(validateVisionCalibration(value))):null;
 const max=kind==='jpeg'?4*1024*1024:64*1024;
 if(active>=8)throw fail('공간분석 요청 한도 초과',503);
 active++;
 try{return await new Promise((resolve,reject)=>{
  let settled=false,timer;
  const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(result);};
  const req=httpRequest({host:'127.0.0.1',port:settings.port,path:target,method:verb,headers:{Authorization:'Bearer '+settings.token,Accept:kind==='jpeg'?'image/jpeg':'application/json',...(body?{'Content-Type':'application/json','Content-Length':body.length}:{})},agent:false},res=>{
   let length=0;const chunks=[];
   res.on('data',chunk=>{length+=chunk.length;if(length>max){finish(fail('공간분석 응답 크기 초과',502));req.destroy();}else chunks.push(chunk);});
   res.on('error',()=>finish(fail('공간분석 서비스 통신 실패',503)));
   res.on('end',()=>{
    if(res.statusCode!==200){finish(fail(res.statusCode===400?'보정 요청이 현재 프레임 조건과 맞지 않습니다.':res.statusCode===409||res.statusCode===503?'최신 카메라 프레임 없음 / 서비스 미연결':'공간분석 서비스 연결 또는 인증 실패',res.statusCode===400?400:res.statusCode===409?409:503));return;}
    const payload=Buffer.concat(chunks),type=String(res.headers['content-type']||'');
    try{if(kind==='jpeg'){
      if(!/^image\/jpeg(?:;|$)/i.test(type)||payload.length<4||payload[0]!==255||payload[1]!==216||payload.at(-2)!==255||payload.at(-1)!==217)throw Error();
      finish(null,{kind,data:payload});
     }else{
      if(!/^application\/json(?:;|$)/i.test(type))throw Error();
      const x=JSON.parse(payload.toString()),frame=Array.isArray(x.frame_size)&&x.frame_size.length===2&&x.frame_size.every(v=>Number.isInteger(v)&&finite(v,0,16384))?x.frame_size:[0,0];
      const fresh=x.camera_online===true&&x.analysis_active===true&&finite(x.frame_age_sec,0,3)&&frame.every(v=>v>0);
      const config=validateVisionCalibration(Object.fromEntries(configKeys.map(k=>[k,x.config?.[k]])));
      finish(null,{kind,data:{connected:true,camera_online:fresh,analysis_active:fresh,running:x.running===true,last_frame_at:fresh&&typeof x.last_frame_at==='string'?x.last_frame_at:null,frame_size:fresh?frame:[0,0],people_count:fresh&&Number.isInteger(x.people_count)&&finite(x.people_count,0,100000)?x.people_count:null,fps:fresh&&finite(x.fps,0,100000)?x.fps:null,calibrated:x.calibrated===true,depth_active:x.depth_sensor?.active===true,config}});
     }}catch{finish(fail('공간분석 응답 계약 오류',502));}
   });
  });
  req.on('error',()=>finish(fail('공간분석 서비스 미연결',503)));
  timer=setTimeout(()=>{finish(fail('공간분석 응답 시간 초과',503));req.destroy();},4000);req.end(body);
 });}finally{active--;}
}
