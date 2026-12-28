import { loadCampusSnapshot, subscribeCampusSnapshot } from '../../campus/local-data.js';

function failure(message,code='LOCAL_OPERATION_UNAVAILABLE'){return {data:null,error:{message,code},count:null};}
async function request(url,body){
 try{
  const response=await fetch(url,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
  const json=await response.json();return response.ok?{data:json,error:null}:failure(json.error||`HTTP ${response.status}`,String(response.status));
 }catch(e){return failure(e.message,'LOCAL_SERVER_UNAVAILABLE');}
}
const mutations='현재 로컬 검토 절차가 연결되지 않은 작업입니다. 실외 변경은 로컬 후보 검토 화면을 사용하세요.';
const authListeners=new Set();
const emit=(event,user)=>{for(const cb of authListeners)cb(event,user?{user}:null);};
const auth={
 async signInWithPassword(body){const r=await request('/api/campus/auth/login',body);if(!r.error)emit('SIGNED_IN',r.data.user);return {...r,data:r.data||{user:null}};},
 async signOut(){const r=await request('/api/campus/auth/logout',{});emit('SIGNED_OUT',null);return r;},
 async getUser(){const r=await request('/api/campus/auth/session');return {...r,data:r.data||{user:null}};},
 async getSession(){const r=await this.getUser();return {...r,data:{session:r.data.user?{user:r.data.user}:null}};},
 signUp:async()=>failure('로컬 관리자 계정은 운영자가 사전에 등록해야 합니다.'),
 resetPasswordForEmail:async()=>failure('이메일 재설정 서비스가 제거되었습니다. 로컬 운영자에게 문의하세요.'),
 onAuthStateChange(cb){authListeners.add(cb);void this.getUser().then(r=>cb('INITIAL_SESSION',r.data.user?{user:r.data.user}:null));return {data:{subscription:{unsubscribe:()=>authListeners.delete(cb)}}};}
};
class LocalRead {
 constructor(table){this.table=table;this.filters=[];this.orders=[];this.cols='*';this.max=null;this.first=0;this.one=null;this.write=false;this.opts={};}
 select(cols='*',opts={}){this.cols=cols;this.opts=opts;return this;}
 eq(k,v){this.filters.push(row=>String(row[k])===String(v));return this;}
 neq(k,v){this.filters.push(row=>String(row[k])!==String(v));return this;}
 in(k,vs){const keys=new Set(vs.map(String));this.filters.push(row=>keys.has(String(row[k])));return this;}
 gte(k,v){this.filters.push(row=>row[k]>=v);return this;}
 lte(k,v){this.filters.push(row=>row[k]<=v);return this;}
 gt(k,v){this.filters.push(row=>row[k]>v);return this;}
 lt(k,v){this.filters.push(row=>row[k]<v);return this;}
 order(k,{ascending=true}={}){this.orders.push([k,ascending]);return this;}
 limit(n){this.max=Math.max(0,Number(n));return this;}
 range(a,b){this.first=Math.max(0,a);this.max=Math.max(0,b-a+1);return this;}
 single(){this.one='required';return this;}
 maybeSingle(){this.one='optional';return this;}
 insert(){this.write=true;return this;}update(){this.write=true;return this;}delete(){this.write=true;return this;}upsert(){this.write=true;return this;}
 async run(){
  if(this.write)return failure(mutations);
  try{
   let rows;
   if(this.table==='admin_users'){const r=await auth.getUser();if(r.error||!r.data.user)return failure('인증이 필요합니다.','AUTH_REQUIRED');rows=[r.data.user];}
   else{
    const tables=(await loadCampusSnapshot()).tables;
    const name=this.table==='indoor_floors'?'floors':this.table;
    if(!Object.hasOwn(tables,name))return failure(`로컬 데이터 이관 미완료: ${name}`);
    rows=tables[name];
   }
   rows=rows.filter(row=>this.filters.every(filter=>filter(row)));
   if(this.orders.length)rows.sort((a,b)=>{for(const [k,asc] of this.orders){let c=String(a[k]??'').localeCompare(String(b[k]??''),undefined,{numeric:true});if(c)return asc?c:-c;}return 0;});
   const count=rows.length;rows=rows.slice(this.first,this.max===null?undefined:this.first+this.max);
   if(this.cols!=='*'){
    const cols=this.cols.split(',').map(v=>v.trim());if(cols.some(k=>!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)))return failure('관계형 데이터 조회는 로컬 이관 후 연결됩니다.');
    rows=rows.map(row=>Object.fromEntries(cols.map(k=>[k,row[k]??null])));
   }
   if(this.one){if(rows.length===1)return {data:rows[0],error:null,count};if(!rows.length&&this.one==='optional')return {data:null,error:null,count};return failure('단일 행 조건을 충족하지 않습니다.');}
   return {data:this.opts.head?null:rows,error:null,count:this.opts.count?count:null};
  }catch(e){return failure(e.message,'LOCAL_DATA_ERROR');}
 }
 then(resolve,reject){return this.run().then(resolve,reject);}
}
function createChannel(){const subscriptions=[];let stop;return {on(_type,filter,cb){subscriptions.push([filter,cb]);return this;},subscribe(){let previous;stop=subscribeCampusSnapshot(data=>{for(const [filter,cb] of subscriptions){if(!Object.hasOwn(data.tables,filter.table))continue;const rows=data.tables[filter.table];const encoded=JSON.stringify(rows);if(previous?.[filter.table]===encoded)continue;cb({eventType:'SNAPSHOT',new:null});}previous=Object.fromEntries(Object.entries(data.tables).map(([k,v])=>[k,JSON.stringify(v)]));});return this;},unsubscribe(){stop?.();}};}
export const localApi={from:table=>new LocalRead(table),auth,channel:createChannel,removeChannel:channel=>channel.unsubscribe(),storage:{from:()=>({upload:async()=>failure(mutations),getPublicUrl:()=>({data:{publicUrl:null},error:{message:mutations}})})}};
export const login=(email,password)=>auth.signInWithPassword({email,password});
export const logout=()=>auth.signOut();export const getUser=()=>auth.getUser();
export const fetchTable=table=>localApi.from(table).select('*');
export const insertRow=(table,data)=>localApi.from(table).insert(data);
export const updateRow=(table,id,data)=>localApi.from(table).update(data).eq('id',id);
export const deleteRow=(table,id)=>localApi.from(table).delete().eq('id',id);
