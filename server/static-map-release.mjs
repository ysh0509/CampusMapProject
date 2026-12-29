import {createHash} from 'node:crypto';
import {cp,mkdir,readFile,readdir,writeFile,lstat,rename,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {PUBLIC_SNAPSHOT_SQL,projectSnapshot} from './campus-public-data.mjs';
import {floorRedrawSvg} from './floorplan-reconstruction.mjs';
import {loadCampusMapContext} from './campus-outdoor-survey.mjs';
import {readTransitData} from './transit-public-data.mjs';
const CAMPUS='10000000-0000-0000-0000-000000000001',root=path.resolve(import.meta.dirname,'..');
const digest=value=>createHash('sha256').update(value).digest('hex');
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
// No future restriction may be lost by a static release. Exclude approved
// paths subject to any scheduled non-open restriction; do not re-open a
// currently excluded path after time expires. Future construction footprints
// likewise hold intersecting public graph and areas pending a newer export.
const staticRiskSql=`with zones as(select distinct z.id,z.geometry from campus_ops.construction_zones z join campus_ops.construction_zone_reviews v on v.zone_id=z.id where z.campus_id=$1 and v.state='CLOSED' and (v.effective_from>now() or exists(select 1 from campus_ops.current_construction_zones c where c.id=z.id))), blocked_nodes as(select n.id from campus_flow.routing_nodes n join zones z on st_intersects(n.position,z.geometry) where n.campus_id=$1 and n.scope='OUTDOOR'), blocked_edges as(select e.id from campus_flow.routing_edges e where e.campus_id=$1 and e.is_active and (exists(select 1 from campus_ops.route_reviews r where r.edge_id=e.id and r.review_kind='RESTRICTION' and r.restriction<>'OPEN' and r.effective_from>now()) or (e.scope='OUTDOOR' and exists(select 1 from zones z where st_intersects(e.path_geometry,z.geometry))))), blocked_areas as(select a.id from campus_geo.outdoor_walkable_areas a where a.campus_id=$1 and exists(select 1 from zones z where st_intersects(a.polygon,z.geometry))) select coalesce((select array_agg(id) from blocked_nodes),'{}'::uuid[]) nodes,coalesce((select array_agg(id) from blocked_edges),'{}'::uuid[]) edges,coalesce((select array_agg(id) from blocked_areas),'{}'::uuid[]) areas`;
export function staticProjection(raw,risk){
 const snapshot=projectSnapshot(raw),t=snapshot.tables,n=new Set(risk.nodes||[]),e=new Set(risk.edges||[]),a=new Set(risk.areas||[]);
 t.outdoor_nodes=t.outdoor_nodes.filter(x=>!n.has(x.id));
 const known=new Set([...t.outdoor_nodes,...t.indoor_nodes].map(x=>x.id));
 for(const key of ['outdoor_edges','indoor_edges','transfer_edges'])t[key]=t[key].filter(x=>!e.has(x.id)&&known.has(x.from_node)&&known.has(x.to_node)).map(x=>({...x,congestion:0}));
 for(const key of ['walkable_areas','outdoor_walkable_areas'])t[key]=t[key].filter(x=>!a.has(x.id)&&x.portals.every(p=>known.has(p.id))).map(x=>({...x,congestion:0}));
 t.outdoor_pois=t.outdoor_pois.map(x=>({...x,routing_node_id:known.has(x.routing_node_id)?x.routing_node_id:null}));
 snapshot.source='STATIC_APPROVED_EXPORT';snapshot.dynamicState='NOT_CONNECTED';
 for(const floor of t.floors)if(floor.reconstruction_id){if(!idPattern.test(floor.reconstruction_id))throw Error('Bad public floor identity');floor.map_image_url='map-data/floors/'+floor.reconstruction_id+'.svg';}
 return snapshot;
}
export async function readStaticRelease(pool){
 const c=await pool.connect();
 try{
  await c.query('begin isolation level repeatable read read only');
  const row=(await c.query(PUBLIC_SNAPSHOT_SQL,[CAMPUS])).rows[0],risk=(await c.query(staticRiskSql,[CAMPUS])).rows[0];
  const snapshot=staticProjection(row.snapshot,risk),svgs={};
  for(const floor of snapshot.tables.floors)if(floor.reconstruction_id&&!Object.hasOwn(svgs,floor.reconstruction_id)){const svg=await floorRedrawSvg(c,floor.reconstruction_id,{publicOnly:true});if(!svg.startsWith('<svg')||/<(?:image|script|foreignObject)\b|data:image|javascript:/i.test(svg))throw Error('Non-static public SVG');svgs[floor.reconstruction_id]=svg;}
  const generatedAt=(await c.query('select transaction_timestamp() as stamp')).rows[0].stamp.toISOString();
  await c.query('commit');
  const context=await loadCampusMapContext();if(context.routingEligible!==false)throw Error('Reference map must stay non-routable');
  const transit=await readTransitData(),body=JSON.stringify(snapshot),contextBody=JSON.stringify(context),transitBody=JSON.stringify(transit),revision=digest(body+'\n'+contextBody+'\n'+JSON.stringify(svgs)+'\n'+transitBody);
  return {snapshot,context,svgs,transit,release:{revision,sourceRevision:String(row.revision),generatedAt,dynamicState:'NOT_CONNECTED',scheduledRestrictionPolicy:'CONSERVATIVE_EXCLUSION',files:{'map-data/snapshot.json':digest(body),'map-data/context.json':digest(contextBody),'map-data/transit-network.json':digest(transitBody),...Object.fromEntries(Object.entries(svgs).map(([id,v])=>['map-data/floors/'+id+'.svg',digest(v)]))}}};
 }catch(e){await c.query('rollback').catch(()=>{});throw e;}finally{c.release();}
}
function relativeMarkup(text,filename){const depth=path.posix.dirname(filename)==='.'?0:path.posix.dirname(filename).split('/').length,prefix='../'.repeat(depth)||'./';return text.replace(/(["'])(\/(?:assets|css|js|html|mobile)\/[^"'\s]*|\/)\1/g,(_,q,v)=>q+prefix+v.slice(1)+q);}
export async function writeStaticRelease(directory,data){
 const output=path.resolve(directory);
 if(output===root||root.startsWith(output+path.sep))throw Error('Refusing to overwrite source project');
 // Generate in a sibling temporary directory; require a fresh target.
 try{await lstat(output);throw Error('Output already exists; use a new directory');}catch(e){if(e.code!=='ENOENT')throw e;}
 await mkdir(path.dirname(output),{recursive:true});const tmp=await mkdtemp(path.join(path.dirname(output),'.campus-static-'));
 try{
  // Explicit asset allow-list prevents a future private file or symlink in a
  // UI directory from becoming an accidental public export.
  const publicFiles=['assets/vendor/leaflet/LICENSE','assets/vendor/leaflet/leaflet.css','assets/vendor/leaflet/leaflet.js',...['layers-2x.png','layers.png','marker-icon-2x.png','marker-icon.png','marker-shadow.png'].map(f=>'assets/vendor/leaflet/images/'+f),'assets/images/campus-bg.jpg','assets/images/favicon.png',...['local-basemap.css','map_indoor.css','map_outdoor.css','nav.css','transit.css'].map(f=>'css/campus/'+f),...['map.css','map_indoor.html','map_outdoor.html','navigate.html','transit.html'].map(f=>'html/campus/'+f),...['graph_manager.js','heuristic.js','image_location_classifier.js','indexed-routing.js','local-data.js','map_core.js','map_indoor.js','map_outdoor.js','navigate.js','outdoor-request-selection.js','osm-radius-graph.js','outdoor-walkable-areas.js','pathWorker.js','pathfinder.js','renderer.js','route_metrics.js','runtime-mode.js','transit.js','transit-network.js','walkable-areas.js'].map(f=>'js/campus/'+f),'mobile/mobile.css','mobile/mobile.html','mobile/mobile.js'];
  for(const file of publicFiles){const source=path.join(root,file),dest=path.join(tmp,file);if(!(await lstat(source)).isFile())throw Error('Nonregular public asset '+file);await mkdir(path.dirname(dest),{recursive:true});await cp(source,dest);}
  for(const dir of ['html/campus','mobile'])for(const file of await readdir(path.join(tmp,dir)))if(file.endsWith('.html')){const loc=dir+'/'+file,source=await readFile(path.join(tmp,loc),'utf8');await writeFile(path.join(tmp,loc),relativeMarkup(source,loc));}
  const t=data.snapshot.tables,day=data.release.generatedAt.slice(0,10),advisory=data.release.sourceMode==='OSM_ADVISORY';
  const landing=`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>동국대 캠퍼스맵</title><link rel="icon" href="./assets/images/favicon.png"><style>
  :root{font-family:system-ui,sans-serif;background:#eef3ef;color:#183b34}*{box-sizing:border-box}body{margin:0}header{padding:22px clamp(20px,7vw,100px);display:flex;align-items:center;gap:12px;background:white;border-bottom:1px solid #d5e0d9}header strong{letter-spacing:-.04em;font-size:19px}.badge{margin-left:auto;background:#e0ebe5;border-radius:100px;padding:8px 14px;font-weight:700;font-size:12px}main{max-width:1100px;margin:0 auto;padding:clamp(36px,8vw,100px) 24px}small{color:#53726a;font-weight:650}h1{font-size:clamp(35px,5vw,65px);line-height:1.13;letter-spacing:-.06em;margin:16px 0}p{line-height:1.65}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(245px,1fr));gap:14px;margin:32px 0}.card{background:white;border:1px solid #c9d9d0;border-radius:15px;padding:22px;text-decoration:none;color:inherit;display:flex;min-height:160px;flex-direction:column;gap:8px}.card:hover,.card:focus-visible{border-color:#17695e;outline:2px solid #17695e}.card b{font-size:20px}.card span{color:#55746d}.card em{font-style:normal;color:#17695e;font-weight:700;margin-top:auto}aside{background:#fff9ec;border:1px solid #e8d7ae;border-radius:12px;padding:15px 20px;color:#705524}footer{font-size:12px;color:#53726a;text-align:center;padding:16px}a{color:inherit}</style></head><body><header><strong>동국대 캠퍼스맵</strong><span class="badge">${advisory?'OSM 예상 경로':'정적 지도'}</span></header><main><small>서울캠퍼스 · CAMPUS GUIDE</small><h1>어디로 갈까요?</h1><p>${advisory?'공개 OSM의 실제 연결 정보를 기반으로 실외 예상 경로를 계산합니다. 현장 미검증 자료이며 보행 중 실제 안내를 우선하세요.':'건물·광장·주변 역 위치를 살펴보고, 확인된 실내외 보행 경로를 이용할 수 있습니다.'}</p><section>
  <a class="card" href="./html/campus/map_outdoor.html"><b>캠퍼스 길찾기</b><span>교내 보행로 · 주변 800m · 경로 유형 선택</span><em>지도 열기 →</em></a>
  <a class="card" href="./html/campus/transit.html"><b>지하철 환승 길찾기</b><span>3·4호선 대상역 및 1·2·5·6호선 환승 연결</span><em>노선 탐색 →</em></a>
  ${advisory?'':`<a class="card" href="./html/campus/map_indoor.html"><b>건물별 실내 지도</b><span>승인된 층별 벡터 평면도와 실내 길찾기</span><em>층 선택 →</em></a>
  <a class="card" href="./html/campus/navigate.html"><b>실내외 통합 탐색</b><span>출입구와 층간 이동을 연결하는 통합 경로</span><em>경로 탐색 →</em></a>`}
  </section><aside><strong>지도 갱신: ${day}</strong><p>${advisory?`OSM 실외 예상 경로 ${t.outdoor_edges.length}개. 로터스관 영향 구간, 미확인 출입구와 실내 연결은 제외했으며 혼용도로 및 계단 회피는 안전·무장애를 보증하지 않습니다.`:`공개 승인 경로: 실외 ${t.outdoor_edges.length}개 · 실내 ${t.indoor_edges.length}개 · 출입 연결 ${t.transfer_edges.length}개. 승인된 경로가 없는 구역에서는 길찾기를 제공하지 않습니다.`} 이 지도는 정적 자료이며 실시간 혼잡도와 현장 통제는 연동되지 않습니다. 실제 통행 제한 안내를 우선하세요.</p></aside><p><a href="./mobile/mobile.html">모바일 화면 열기</a></p></main><footer>© OpenStreetMap contributors (ODbL) · 동국대학교 캠퍼스맵 프로젝트</footer></body></html>`;
  await writeFile(path.join(tmp,'index.html'),landing);
  // Compile-only entry point: normal local code remains database-backed.
  const rt=await readFile(path.join(root,'js/campus/runtime-mode.js'),'utf8');await writeFile(path.join(tmp,'js/campus/runtime-mode.js'),rt.replace('export const staticRelease=null;',`export const staticRelease=${JSON.stringify(data.release)};`));
  await mkdir(path.join(tmp,'map-data/floors'),{recursive:true});
  await writeFile(path.join(tmp,'map-data/snapshot.json'),JSON.stringify(data.snapshot));await writeFile(path.join(tmp,'map-data/context.json'),JSON.stringify(data.context));
  await writeFile(path.join(tmp,'map-data/transit-network.json'),JSON.stringify(data.transit));
  await writeFile(path.join(tmp,'map-data/release.json'),JSON.stringify(data.release,null,2));
  for(const [id,svg] of Object.entries(data.svgs))await writeFile(path.join(tmp,'map-data/floors',id+'.svg'),svg);
  for(const [name,hash] of Object.entries(data.release.files))if(digest(await readFile(path.join(tmp,name)))!==hash)throw Error('Static release file digest mismatch');
  await writeFile(path.join(tmp,'.nojekyll'),'');
  await rename(tmp,output);return data.release;
 }catch(e){await rm(tmp,{recursive:true,force:true});throw e;}
}
