// On-demand local setup for a downloaded checkout. Docker mode never deletes
// volumes or resets an existing database; native mode uses only supplied local
// connection settings. No credential is printed or saved to the repository.
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {Pool} from 'pg';
import {localRuntimeStatus} from '../server/local-runtime-status.mjs';
const mode=process.argv[2];
const root=new URL('..',import.meta.url);
const container='campus-flow-local-db';
const compose=['compose','-p','local','-f','database/local/compose.yaml'];
function fail(s){throw new Error(s);}
function docker(args,{env=process.env,optional=false}={}){
 const r=spawnSync('docker',args,{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:8*1024*1024});
 if(r.error?.code==='ENOENT')fail('Docker CLI가 설치되어 있지 않습니다. Docker Desktop을 실행하거나 PostgreSQL/PostGIS 네이티브 환경을 사용하세요.');
 if(r.status!==0&&!optional)fail('Docker 실행 실패. Docker Desktop/엔진이 실행 중인지 확인하세요.');
 return r.status===0?r.stdout.trim():null;
}
async function secret(prompt,minLength=12){
 if(!process.stdin.isTTY)fail('비밀번호 환경변수 CAMPUS_FLOW_DB_PASSWORD 또는 대화형 터미널이 필요합니다.');
 process.stdout.write(prompt);const muted=new Writable({write(_chunk,_encoding,cb){cb();}});const rl=createInterface({input:process.stdin,output:muted,terminal:true});
 try{const s=await rl.question('');process.stdout.write('\n');if(s.length<minLength||s.length>256)fail('로컬 DB 비밀번호 길이를 확인하세요.');return s;}finally{rl.close();}
}
function portBinding(value){const matches=String(value??'').split(/\r?\n/).filter(Boolean);if(matches.length!==1||!/^127\.0\.0\.1:\d+$/.test(matches[0]))fail('DB 포트가 루프백 전용으로 설정되어 있지 않습니다. 보안상 시작하지 않습니다.');const port=Number(matches[0].split(':').at(-1));if(!Number.isInteger(port)||port<1||port>65535)fail('잘못된 PostgreSQL 포트');return String(port);}
async function dockerEnv(){
 docker(['info','--format','{{.ServerVersion}}']);
 const inspected=docker(['inspect','--format','{{json .}}',container],{optional:true});
 let password,port,startedHere=false;
 try{if(inspected){
  const info=JSON.parse(inspected);if(info.Config?.Labels?.['com.docker.compose.service']!=='postgres'||info.Config?.Labels?.['com.docker.compose.project']!=='local')fail('같은 이름의 컨테이너가 캠퍼스맵 Compose DB인지 확인할 수 없습니다. 기존 컨테이너에 손대지 않습니다.');
  const binding=info.HostConfig?.PortBindings?.['5432/tcp'];if(!Array.isArray(binding)||binding.length!==1||binding[0].HostIp!=='127.0.0.1')fail('기존 컨테이너가 루프백 전용 DB가 아닙니다. 시작하지 않습니다.');
  const expected=info.Config.Env?.filter(v=>v.startsWith('POSTGRES_PASSWORD='));if(expected?.length!==1)fail('기존 컨테이너 DB 비밀번호 설정을 확인할 수 없습니다.');
  password=expected[0].slice('POSTGRES_PASSWORD='.length);
  if(!password)fail('비밀번호가 없는 DB는 사용하지 않습니다.');
  if(!info.State.Running){console.log('기존 캠퍼스맵 DB 시작(데이터 유지)');docker(['start',container]);startedHere=true;}
  port=portBinding(docker(['port',container,'5432/tcp']));
 }else{
  const existingVolume=docker(['volume','inspect','--format','{{.Name}}','campus-flow-postgres-data'],{optional:true});
  if(existingVolume)console.log('기존 DB 볼륨이 발견되었습니다. 삭제하거나 재초기화하지 않습니다. 기존 비밀번호를 사용하세요.');
  password=process.env.CAMPUS_FLOW_DB_PASSWORD||await secret('로컬 PostgreSQL 비밀번호(12자 이상, 화면에 표시되지 않음): ');
  if(!existingVolume&&password.length<12)fail('새로운 DB에는 12자 이상의 비밀번호가 필요합니다.');
  console.log('캠퍼스맵 PostgreSQL/PostGIS를 시작합니다.');
  docker([...compose,'up','-d'],{env:{...process.env,CAMPUS_FLOW_DB_PASSWORD:password}});startedHere=true;
  port=portBinding(docker(['port',container,'5432/tcp']));
 }
 return {env:{...process.env,LOCAL_DB_HOST:'127.0.0.1',LOCAL_DB_PORT:port,LOCAL_DB_NAME:'campus_flow',LOCAL_DB_USER:'campus_flow',LOCAL_DB_PASSWORD:password,LOCAL_ADMIN_AUTH:'required'},startedHere};
 }catch(error){if(startedHere)docker(['stop',container],{optional:true});throw error;}
}
async function nativeEnv(){
 const env={...process.env,LOCAL_ADMIN_AUTH:'required'};
 if(!['127.0.0.1','localhost','::1'].includes(env.LOCAL_DB_HOST||'127.0.0.1'))fail('루프백 전용 PostgreSQL만 지원합니다.');
 // Existing local PostgreSQL commonly listens on 5432, unlike Compose 55432.
 // Explicit environment variables win; an interactive Windows download can
 // supply the remaining parameters without saving a password or editing files.
 if(process.stdin.isTTY&&(!env.LOCAL_DB_PORT||!env.LOCAL_DB_NAME||!env.LOCAL_DB_USER)){
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{env.LOCAL_DB_PORT=env.LOCAL_DB_PORT||(await rl.question('기존 로컬 PostgreSQL 포트 [5432]: ')).trim()||'5432';
   env.LOCAL_DB_NAME=env.LOCAL_DB_NAME||(await rl.question('이미 생성한 데이터베이스 이름 [campus_flow]: ')).trim()||'campus_flow';
   env.LOCAL_DB_USER=env.LOCAL_DB_USER||(await rl.question('DB 사용자 [postgres]: ')).trim()||'postgres';}finally{rl.close();}
 }
 if(!env.LOCAL_DB_PASSWORD&&process.stdin.isTTY)env.LOCAL_DB_PASSWORD=await secret('기존 로컬 DB 비밀번호(화면에 표시되지 않음): ',1);
 const port=Number(env.LOCAL_DB_PORT||55432);if(!Number.isInteger(port)||port<1||port>65535)fail('잘못된 PostgreSQL 포트');
 return env;
}
async function waitDatabase(env){
 const pool=new Pool({host:env.LOCAL_DB_HOST||'127.0.0.1',port:Number(env.LOCAL_DB_PORT||55432),database:env.LOCAL_DB_NAME||'campus_flow',user:env.LOCAL_DB_USER||'campus_flow',password:env.LOCAL_DB_PASSWORD,connectionTimeoutMillis:1000,max:1});
 try{let last;for(let i=0;i<45;i++){last=await localRuntimeStatus(pool,{passwordConfigured:Boolean(env.LOCAL_DB_PASSWORD)});if(last.database==='READY')return last;if(last.database==='SCHEMA_REQUIRED'&&mode==='native')return last;await new Promise(r=>setTimeout(r,1000));}return last;}finally{await pool.end();}
}
async function program(file,env){return await new Promise((resolve,reject)=>{
 const child=spawn(process.execPath,[file],{cwd:root,env,stdio:'inherit',windowsHide:true});
 const interrupt=()=>child.kill('SIGINT'),terminate=()=>child.kill('SIGTERM'),cleanup=()=>{process.off('SIGINT',interrupt);process.off('SIGTERM',terminate);};
 process.on('SIGINT',interrupt);process.on('SIGTERM',terminate);
 child.on('error',error=>{cleanup();reject(error);});child.on('exit',(code,signal)=>{cleanup();resolve(signal?1:code??1);});
});}
async function main(){
 if(!['docker','native'].includes(mode)){console.log('사용법: npm run local:setup:docker 또는 npm run local:setup:native (공개 참고 지도만은 npm start)');return mode==='--help'?0:2;}
 const setup=mode==='docker'?await dockerEnv():{env:await nativeEnv(),startedHere:false};const env=setup.env;
 try{console.log('로컬 DB 및 캠퍼스맵 스키마 준비 상태 확인 중…');const status=await waitDatabase(env);if(status.database!=='READY')fail(status.message+' 기존 DB 삭제/재초기화는 수행하지 않았습니다.');
 if(status.administrator!=='READY'){
  if(!process.stdin.isTTY)fail('최초 관리자 계정이 필요합니다. 대화형 터미널에서 다시 실행하세요.');
  console.log('최초 로컬 관리자 계정을 등록합니다.');if(await program('scripts/bootstrap-local-admin.mjs',env)!==0)fail('관리자 초기 계정 등록 실패. 기존 데이터는 삭제하지 않았습니다.');
 }
 console.log('관리자 및 지도: http://127.0.0.1:'+(env.LOCAL_VALIDATION_PORT||4174));return await program('server/local-validation-server.mjs',env);
 }finally{if(setup.startedHere){console.log('이번 실행에서 시작한 로컬 DB를 중지합니다(데이터 유지).');if(docker(['stop',container],{optional:true})===null)console.error('DB 자동 중지 실패; docker stop '+container+' 명령으로 중지하세요.');}}
}
try{process.exitCode=await main();}catch(e){console.error('실행 안내:',e.message);process.exitCode=1;}
