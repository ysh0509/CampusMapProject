// This source module is for the normal authenticated local service. The static
// exporter replaces this file only in its separate public output directory.
export const staticRelease=null;
export function campusAsset(path){return new URL('../../'+path.replace(/^\/+/,''),import.meta.url).href;}
export function campusContextUrl(){return staticRelease?campusAsset('map-data/context.json'):'/api/campus/context';}
// Static files are content-addressed by the release manifest; fail closed on
// a stale/mixed host deployment rather than combining revisions.
export async function releaseBytes(file){
 if(!staticRelease||!Object.hasOwn(staticRelease.files,file))throw Error('승인된 정적 지도 파일이 아닙니다.');
 const url=new URL(campusAsset(file));url.searchParams.set('v',staticRelease.revision);
 const response=await fetch(url,{cache:'default'});if(!response.ok)throw Error('정적 지도 파일 조회 실패');
 const bytes=await response.arrayBuffer();
 if(!globalThis.crypto?.subtle)throw Error('정적 지도 검증에는 HTTPS 또는 localhost가 필요합니다.');
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
 if(hash!==staticRelease.files[file])throw Error('정적 지도 버전이 서로 다릅니다. 새로고침하십시오.');
 return bytes;
}

export async function releaseJson(file){return JSON.parse(new TextDecoder().decode(await releaseBytes(file)));}
