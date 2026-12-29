import {staticRelease,campusAsset,releaseJson} from './runtime-mode.js';
import {extendOsmAdvisory} from './osm-radius-graph.js';
// Same-origin read-only map snapshot; no hosted SDK or credentials.
let snapshot=null, pending=null, etag=null, fetchedAt=0,advisorySnapshot=null;
// Source-based advisory routing is a distinct, explicitly selected public
// view. It must NEVER populate the DB/approved snapshot or bypass a DB outage.
export const advisoryView=Boolean(staticRelease?.sourceMode==='OSM_ADVISORY'||(!staticRelease&&globalThis.location&&new URLSearchParams(location.search).get('source')==='osm'));
export const advisoryMessage='OSM 예상 보행 경로 · 현장 미검증 · 차량 혼용도로 및 통제 주의 · 계단 회피 ≠ 무장애';
async function loadAdvisorySnapshot(){
 if(advisorySnapshot)return advisorySnapshot;
 let data;
 if(staticRelease)data=await releaseJson('map-data/snapshot.json');
 else {const [r,x]=await Promise.all(['osm-routing.json','osm-radius-graph.json'].map(f=>fetch(campusAsset('assets/reference/'+f),{cache:'default'})));if(!r.ok||!x.ok)throw Error('OSM 길찾기 데이터 조회 실패');data=extendOsmAdvisory(await r.json(),await x.json());}
 if(data.source!=='OSM_ADVISORY'||data.advisory!==true||!data.tables||data.tables.indoor_edges.length||data.tables.transfer_edges.length)throw Error('OSM 예상 경로 계약 불일치');
 data.snapshotETag=staticRelease?.revision??'osm-advisory-'+data.asOf;
 advisorySnapshot=data;return data;
}
// The fallback is intentionally empty of reviewed data. The separately
// bundled reference context provides the picture, never a routing graph.
export const referenceOnlySnapshot=Object.freeze({source:'REFERENCE_ONLY',dynamicState:'UNAVAILABLE',referenceOnly:true,snapshotETag:'reference-only',tables:Object.freeze(Object.fromEntries(['buildings','floors','indoor_nodes','outdoor_nodes','indoor_edges','outdoor_edges','transfer_edges','node_status','walkable_areas','outdoor_walkable_areas','outdoor_pois','construction_zones'].map(k=>[k,Object.freeze([])])))});
export const referenceOnlyMessage='DB 미연결 · 참고 지도만 표시됩니다. 경로 탐색 및 실내 데이터는 로컬 DB에 연결하세요.';
export async function loadCampusSnapshot({force=false}={}) {
  if(snapshot&&staticRelease)return snapshot;
  if(!force && snapshot && Date.now()-fetchedAt<1000)return snapshot;
  if(pending)return pending;
  const task=(async()=>{
    let data,response;
    if(staticRelease){if(staticRelease.sourceMode==='OSM_ADVISORY')throw Error('승인 DB 스냅샷 없음');data=await releaseJson('map-data/snapshot.json');}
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
// This is the public viewing path only. Admin code still uses the strict
// loadCampusSnapshot contract and must never treat a fallback as DB data.
export async function loadPublicCampusSnapshot(options={}) {
 if(advisoryView)return loadAdvisorySnapshot();
 try{return await loadCampusSnapshot(options);}catch(error){
  if(staticRelease)throw error; // do not hide integrity failures of a release
  snapshot=null;etag=null;fetchedAt=0; // invalidate stale authorizations/routes
  return referenceOnlySnapshot;
 }
}
export function subscribeCampusSnapshot(onChange,onError=()=>{},{publicView=false,initial=null}={}) {
  if(staticRelease||publicView&&advisoryView)return ()=>{}; // no socket, polling, database or live-state claim
  let stopped=false,timer,running=false,queued=false,previous=initial??snapshot;
  const schedule=()=>{if(!stopped)timer=setTimeout(poll,5000);};
  const poll=async()=>{
    if(stopped)return;clearTimeout(timer);
    if(running){queued=true;return;}running=true;
    try{if(typeof document==='undefined'||!document.hidden){const next=await (publicView?loadPublicCampusSnapshot:loadCampusSnapshot)({force:true});if(previous&&previous!==next)await onChange(next);previous=next;}}
    catch(e){onError(e);}finally{running=false;if(queued){queued=false;void poll();}else schedule();}
  };
  // Committed local writes invalidate immediately; bounded polling catches
  // expiry and changes made by independently managed DB clients.
  let source=null;if(typeof EventSource!=='undefined'&&!initial?.referenceOnly){source=new EventSource('/api/campus/events');source.addEventListener('changed',()=>{void poll();});}
  schedule();
  const visible=()=>{if(!document.hidden)void poll();};
  if(typeof document!=='undefined')document.addEventListener('visibilitychange',visible);
  const stop=()=>{stopped=true;clearTimeout(timer);source?.close();if(typeof document!=='undefined')document.removeEventListener('visibilitychange',visible);};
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
