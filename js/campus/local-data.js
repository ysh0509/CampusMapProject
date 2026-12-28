// Same-origin read-only map snapshot; no hosted SDK or credentials.
let snapshot=null, pending=null, etag=null, fetchedAt=0;
export async function loadCampusSnapshot({force=false}={}) {
  if(!force && snapshot && Date.now()-fetchedAt<1000)return snapshot;
  if(pending)return pending;
  const task=(async()=>{
    const response=await fetch('/api/campus/snapshot',{cache:'no-store',headers:etag?{'If-None-Match':etag}:{}});
    if(response.status===304 && snapshot){fetchedAt=Date.now();return snapshot;}
    if(!response.ok)throw new Error(`로컬 지도 데이터 조회 실패 (${response.status})`);
    const data=await response.json();
    if(data.source!=='LOCAL_POSTGRESQL'||!data.tables)throw new Error('로컬 지도 응답 계약 불일치');
    snapshot=data;etag=response.headers.get('ETag');fetchedAt=Date.now();return data;
  })();pending=task;
  try{return await task;}finally{if(pending===task)pending=null;}
}
export function subscribeCampusSnapshot(onChange,onError=()=>{}) {
  let stopped=false,timer,previous=snapshot;
  const poll=async()=>{
    if(stopped)return;
    try{if(typeof document==='undefined'||!document.hidden){const next=await loadCampusSnapshot({force:true});if(previous&&previous!==next)await onChange(next);previous=next;}}
    catch(e){onError(e);}finally{if(!stopped)timer=setTimeout(poll,5000);}
  };
  timer=setTimeout(poll,5000);
  const stop=()=>{stopped=true;clearTimeout(timer);};
  if(typeof window!=='undefined')window.addEventListener('pagehide',stop,{once:true});
  return stop;
}
