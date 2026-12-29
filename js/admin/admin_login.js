import { localApi } from './common/adminApi.js';
import { getRuntimeStatus,describeRuntime } from './local/runtime-status.js';
const $=id=>document.getElementById(id),btn=$('login-btn');
let busy=false,runtimeBlocked=false;
const sync=()=>{btn.disabled=busy||runtimeBlocked;};
async function check(){
 $('runtime-retry').disabled=true;
 try{
  const state=await getRuntimeStatus();runtimeBlocked=state.database!=='READY'||state.administrator==='BOOTSTRAP_REQUIRED';
  $('runtime-status').textContent=describeRuntime(state);
 }catch(e){runtimeBlocked=false;$('runtime-status').textContent='실행 상태 미확인 · 서버 연결을 확인하세요. 로그인 시 실제 로컬 인증으로 재확인합니다.';}
 finally{sync();$('runtime-retry').disabled=false;}
}
$('login-form').addEventListener('submit',async e=>{
 e.preventDefault();if(busy||runtimeBlocked)return;busy=true;sync();const el=$('login-error');el.hidden=true;
 try{
  const {error}=await localApi.auth.signInWithPassword({email:$('email').value,password:$('password').value});
  if(error){el.textContent=error.message;el.hidden=false;return;}
  location.replace('/html/admin/local/admin_dashboard.html');
 }catch(error){el.textContent=error.message;el.hidden=false;}
 finally{busy=false;sync();}
});
$('runtime-retry').onclick=check;void check();
