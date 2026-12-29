/** Navigation shared by strict-CSP local admin tools, with session-backed role display. */
const base='/html/admin/local/';
export const localRoutes={
 dashboard:base+'admin_dashboard.html',indoor:base+'local_indoor.html',
 outdoor:base+'outdoor_candidate_validation.html',survey:base+'campus_outdoor_survey.html',
 spatial:base+'admin_spatial_analysis.html',firmware:base+'admin_firmware.html',hardware:base+'local_operations.html?view=hardware',
 camera:base+'local_operations.html?view=camera',vision:base+'local_operations.html?view=vision',
 logs:base+'local_operations.html?view=logs',occupancy:base+'local_operations.html?view=occupancy',
 reviews:base+'local_operations.html?view=reviews',operations:base+'local_operations.html',
 validation:base+'local_db_validation.html',accounts:base+'local_accounts.html',
 login:'/html/admin/admin_login.html',map:'/index.html'
};
let sessionPromise;
export function getSession(){
 if(!sessionPromise)sessionPromise=fetch('/api/campus/auth/session',{cache:'no-store',credentials:'same-origin'})
 .then(async r=>{if(!r.ok)throw new Error('관리자 세션 조회 실패');return (await r.json()).user;});
 return sessionPromise;
}
export async function apiRequest(path,body){
 const r=await fetch(path,{cache:'no-store',credentials:'same-origin',...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Local-Validation':'true'},body:JSON.stringify(body)})});
 const j=await r.json();
 if(r.status===401){location.replace(localRoutes.login);throw Error('관리자 로그인이 필요합니다.');}
 if(!r.ok)throw Object.assign(new Error(j.error||'요청 실패'),{status:r.status});
 return j;
}
const active=()=>location.pathname+location.search;
function link(label,route){
 const a=document.createElement('a');a.textContent=label;a.href=route;
 if(active()===route||location.pathname===route&&!route.includes('?')&&location.search==='')a.setAttribute('aria-current','page');
 return a;
}
function group(label,entries){
 const d=document.createElement('details'),s=document.createElement('summary'),m=document.createElement('div');s.textContent=label;m.className='admin-menu';
 for(const [name,url] of entries)m.append(link(name,url));
 d.append(s,m);return d;
}
async function mount(){
 if(document.getElementById('local-admin-nav'))return;
 const el=document.createElement('div');el.id='local-admin-nav';
 const brand=link('CAMPUS FLOW',localRoutes.dashboard);brand.className='admin-brand-link';
 const nav=document.createElement('nav');nav.setAttribute('aria-label','관리자 기능 메뉴');nav.className='admin-navigation';
 nav.append(link('대시보드',localRoutes.dashboard),
   group('지도 관리',[['실외 노드·경로',localRoutes.outdoor],['실외 조사·고도',localRoutes.survey],['실내 평면도·연결',localRoutes.indoor]]),
   group('장치 관리',[['하드웨어',localRoutes.hardware],['카메라 매핑',localRoutes.camera],['비전 설정',localRoutes.vision],['장치 로그',localRoutes.logs],['펌웨어',localRoutes.firmware]]),
   group('운영 분석',[['카메라 공간 분석',localRoutes.spatial],['혼잡 관측',localRoutes.occupancy],['경로 상태 검토',localRoutes.reviews],['전체 운영 설정',localRoutes.operations]]),
   link('DB 검증',localRoutes.validation),link('사용자 지도',localRoutes.map));
 const account=document.createElement('div');account.className='admin-account';
 el.append(brand,nav,account);document.body.prepend(el);
 const menus=Array.from(nav.querySelectorAll('details'));
 for(const menu of menus)menu.addEventListener('toggle',()=>{if(menu.open)for(const other of menus)if(other!==menu)other.open=false;});
 document.addEventListener('click',e=>{if(!el.contains(e.target))menus.forEach(d=>d.open=false);});
 document.addEventListener('keydown',e=>{if(e.key==='Escape')menus.forEach(d=>d.open=false);});
 try{
  const user=await getSession();
  if(!user?.is_active||!['admin','superadmin'].includes(user.role)){account.append(link('로그인',localRoutes.login));return;}
  const role=document.createElement('span');role.className='admin-role';role.textContent=user.role==='superadmin'?'상위 관리자':'관리자';account.append(role);
  if(user.role==='superadmin')nav.append(link('계정 관리',localRoutes.accounts));
  const logout=document.createElement('button');logout.type='button';logout.textContent='로그아웃';
  logout.onclick=async()=>{logout.disabled=true;try{await apiRequest('/api/campus/auth/logout',{});location.replace(localRoutes.login);}catch(e){logout.disabled=false;logout.textContent='로그아웃 재시도';}};
  account.append(logout);
 }catch{account.append(link('로그인',localRoutes.login));}
}
mount();
