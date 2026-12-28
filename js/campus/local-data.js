import {staticRelease,campusAsset,releaseJson} from './runtime-mode.js';
// Same-origin read-only map snapshot; no hosted SDK or credentials.
let snapshot=null, pending=null, etag=null, fetchedAt=0;
export async function loadCampusSnapshot({force=false}={}) {
  if(snapshot&&staticRelease)return snapshot;
  if(!force && snapshot && Date.now()-fetchedAt<1000)return snapshot;
  if(pending)return pending;
  const task=(async()=>{
    let data,response;
    if(staticRelease)data=await releaseJson('map-data/snapshot.json');
    else {
      response=await fetch('/api/campus/snapshot',{cache:'no-store',headers:etag?{'If-None-Match':etag}:{}});
      if(response.status===304 && snapshot){fetchedAt=Date.now();return snapshot;}
      if(!response.ok)throw new Error(`로컬 지도 데이터 조회 실패 (${response.status})`);
      data=await response.json();
    }
    if(data.source!==(staticRelease?'STATIC_APPROVED_EXPORT':'LOCAL_POSTGRESQL')||!data.tables)throw new Error('로컬 지도 응답 계약 불일치');
    if(staticRelease){for(const floor of data.tables.floors||[]){if(floor.map_image_url)floor.map_image_url=campusAsset(floor.map_image_url)+'?v='+staticRelease.revision;} }
    etag=staticRelease?staticRelease.revision:response.headers.get('ETag');data.snapshotETag=etag;snapshot=data;fetchedAt=Date.now();return data;
  })();pending=task;
  try{return await task;}finally{if(pending===task)pending=null;}
}
export function subscribeCampusSnapshot(onChange,onError=()=>{}) {
  if(staticRelease)return ()=>{}; // no socket, polling, database or live-state claim
  let stopped=false,timer,running=false,queued=false,previous=snapshot;
  const schedule=()=>{if(!stopped)timer=setTimeout(poll,5000);};
  const poll=async()=>{
    if(stopped)return;clearTimeout(timer);
    if(running){queued=true;return;}running=true;
    try{if(typeof document==='undefined'||!document.hidden){const next=await loadCampusSnapshot({force:true});if(previous&&previous!==next)await onChange(next);previous=next;}}
    catch(e){onError(e);}finally{running=false;if(queued){queued=false;void poll();}else schedule();}
  };
  // Committed local writes invalidate immediately; bounded polling catches
  // expiry and changes made by independently managed DB clients.
  let source=null;if(typeof EventSource!=='undefined'){source=new EventSource('/api/campus/events');source.addEventListener('changed',()=>{void poll();});}
  schedule();
  const stop=()=>{stopped=true;clearTimeout(timer);source?.close();};
  if(typeof window!=='undefined')window.addEventListener('pagehide',stop,{once:true});
  return stop;
}

// Floor keys can describe mezzanines, basement sections or roofs. Prefer
// the reviewed display label; never stringify a missing number as "nullF".
export function floorDisplayLabel(floor) {
  const text=String(floor?.name||floor?.label||floor?.floor_key||'').trim();
  return text||(floor?.floor_number!=null?`${floor.floor_number}층`:'층 정보 없음');
}
export function compareFloorLabels(a,b) {
  const an=a.floor_number,bn=b.floor_number;
  if(an!=null&&bn!=null&&Number.isFinite(Number(an))&&Number.isFinite(Number(bn))&&Number(an)!==Number(bn))return Number(an)-Number(bn);
  return floorDisplayLabel(a).localeCompare(floorDisplayLabel(b),undefined,{numeric:true});
}
