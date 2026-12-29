export async function getRuntimeStatus(){
 const response=await fetch('/api/campus/runtime',{cache:'no-store',credentials:'same-origin'});
 if(!response.ok)throw Error('실행 진단 API 조회 실패 ('+response.status+')');
 const state=await response.json();
 if(state.mode!=='LOCAL_NODE'||!['READY','SETUP_REQUIRED','UNREACHABLE','SCHEMA_REQUIRED'].includes(state.database)||!['READY','BOOTSTRAP_REQUIRED','UNKNOWN'].includes(state.administrator))throw Error('실행 진단 응답 형식 불일치');
 return state;
}
export function describeRuntime(state){
 if(state.database==='SETUP_REQUIRED')return '로컬 DB 설정 필요 · 환경 설정 후 npm run local:setup:docker 실행';
 if(state.database==='SCHEMA_REQUIRED')return '로컬 DB 스키마 확인 필요 · 기존 DB 백업 후 초기화 또는 업그레이드 절차 확인';
 if(state.database==='UNREACHABLE')return '로컬 DB 연결 불가 · DB 실행 및 연결 설정 확인 후 다시 확인';
 if(state.administrator==='BOOTSTRAP_REQUIRED')return '로컬 관리자 계정 등록 필요 · npm run local:admin:bootstrap 실행';
 if(state.administrator==='UNKNOWN')return '로컬 DB 연결됨 · 관리자 등록 상태 확인 필요';
 return '로컬 DB 및 관리자 계정 준비 완료';
}
