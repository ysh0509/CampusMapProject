import {staticRelease,loadReferenceContextData} from './runtime-mode.js';
import {advisoryView,advisoryMessage} from './local-data.js';
/** Local, reviewed campus map. External background tiles are opt-in only. */
export function initMap(containerId) {
  const map=L.map(containerId,{zoomControl:false,zoomSnap:.25,zoomDelta:.75}).setView([37.5585,126.9980],18);
  const container=map.getContainer();container.classList.add('campus-local-map');
  const nearbyPane=map.createPane('campus-nearby');nearbyPane.style.zIndex='205';nearbyPane.style.pointerEvents='none';
  const referencePane=map.createPane('campus-reference');referencePane.style.zIndex='220';referencePane.style.pointerEvents='none';
  const referenceLabels=map.createPane('campus-reference-labels');referenceLabels.style.zIndex='230';referenceLabels.style.pointerEvents='none';
  const pane=map.createPane('campus-base');pane.style.zIndex='250';pane.style.pointerEvents='none';
  const labels=map.createPane('campus-labels');labels.style.zIndex='390';labels.style.pointerEvents='none';
  // A separate optional overlay never affects route availability, local
  // geometry, or the selected campus state. Loading a campus map makes no
  // tile request unless the visitor explicitly enables this background.
  const tiles=L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{
    attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',maxNativeZoom:19,maxZoom:22
  });
  const contextLayer=L.layerGroup().addTo(map);
  L.control.layers({}, {'OSM 참고 지도 (미검토)':contextLayer,'외부 OpenStreetMap 배경':tiles},{position:'bottomright',collapsed:false}).addTo(map);
  const fitControl=L.control({position:'bottomleft'});
  fitControl.onAdd=()=>{const host=L.DomUtil.create('div','campus-extent-controls');const button=L.DomUtil.create('button','campus-fit-control',host);button.type='button';button.textContent='캠퍼스 전체';button.disabled=true;L.DomEvent.disableClickPropagation(button);L.DomEvent.on(button,'click',()=>{const bounds=contextLayer.getLayers().find(l=>l.options?.pane==='campus-reference'&&l.getBounds)?.getBounds();if(bounds?.isValid())map.fitBounds(bounds,{padding:[30,30],maxZoom:18});});
   const stations=L.DomUtil.create('button','campus-stations-control',host);stations.type='button';stations.textContent='역 포함';stations.disabled=true;L.DomEvent.disableClickPropagation(stations);L.DomEvent.on(stations,'click',()=>{if(map._campusStationBounds?.isValid())map.fitBounds(map._campusStationBounds,{padding:[35,35],maxZoom:17.5});});const radius=L.DomUtil.create('button','campus-radius-control',host);radius.type='button';radius.textContent='800m 주변';radius.disabled=true;L.DomEvent.disableClickPropagation(radius);L.DomEvent.on(radius,'click',()=>{if(map._campusRadiusBounds?.isValid())map.fitBounds(map._campusRadiusBounds,{padding:[30,30],maxZoom:17.5});});return host;};fitControl.addTo(map);
  void loadReferenceContext(map,contextLayer);
  L.control.zoom({position:'bottomleft'}).addTo(map);
  L.control.scale({imperial:false,position:'bottomleft'}).addTo(map);
  const status=L.control({position:'bottomright'});
  status.onAdd=()=>{const el=L.DomUtil.create('div','campus-map-data-status');el.setAttribute('role','status');el.textContent=staticRelease?'정적 지도 · 실시간 상태 미연동':'교내 검토 지도 불러오는 중';return el;};status.addTo(map);
  map.attributionControl.addAttribution((advisoryView?'OSM 예상 경로 · 현장 미검증 · ©':'교내 검토 데이터 · 일부 경로 미등록 가능 · ©')+ ' <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> (ODbL)');
  return map;
}
let contextRequest=null;
async function loadReferenceContext(map,layer){
 try{
  if(!contextRequest)contextRequest=loadReferenceContextData().catch(e=>{contextRequest=null;throw e;});
  const data=await contextRequest;
  if(data.schema!=='DGU_LOCAL_REFERENCE_MAP_V1'||data.routingEligible!==false)throw Error('invalid reference contract');
  if(data.boundary)layer.addLayer(L.geoJSON(data.boundary,{pane:'campus-reference',interactive:false,style:{className:'campus-reference-boundary',color:'#7f9890',weight:1.2,fillColor:'#dce8da',fillOpacity:.24,dashArray:'6 6'}}));
  const labels=L.layerGroup();const labelCandidates=[];
  const near=data.surrounding;
  if(near?.routingEligible===false){
   // Compact multigeometry for the surrounding area (no external tile fetch).
   // These reference roads/station coordinates are not a public routing graph.
   const ll=p=>[p[1],p[0]];
   if(near.buildingPolygons?.length)layer.addLayer(L.polygon(near.buildingPolygons.map(r=>[r.map(ll)]),{pane:'campus-nearby',interactive:false,className:'campus-nearby-buildings',weight:.65,color:'#c2c9c7',fillColor:'#e1e6e3',fillOpacity:.75}));
   const style={MAJOR:{color:'#b8c3bb',weight:6},LOCAL:{color:'#c0ccc3',weight:3},WALK:{color:'#bdc9bf',weight:1.5,dashArray:'3 4'}};
   for(const [kind,lines] of Object.entries(near.roads||{}))if(style[kind]&&lines.length)layer.addLayer(L.polyline(lines.map(r=>r.map(ll)),{pane:'campus-nearby',interactive:false,className:'campus-nearby-road',opacity:.8,lineCap:'round',...style[kind]}));
   const groups=new Map();for(const a of near.stations||[]){const pts=groups.get(a.name)||[];pts.push(ll(a.coordinate));groups.set(a.name,pts);}
   const boundaries=layer.getLayers().find(l=>l.options?.pane==='campus-reference'&&l.getBounds)?.getBounds();
   map._campusStationBounds=L.latLngBounds(boundaries||[]);
   for(const [name,pts] of groups){for(const p of pts)map._campusStationBounds.extend(p);const center=L.latLngBounds(pts).getCenter();
    layer.addLayer(L.circleMarker(center,{pane:'campus-nearby',interactive:false,radius:5,weight:2,color:'#fff',fillColor:'#d88132',fillOpacity:1,className:'campus-nearby-station'}));
    labelCandidates.push({name,center,className:'campus-station-label',priority:-1,minZoom:14.5});
   }
   for(const a of near.entrances||[]){const center=ll(a.coordinate);map._campusStationBounds.extend(center);layer.addLayer(L.circleMarker(center,{pane:'campus-nearby',interactive:false,radius:3,weight:1,color:'#fff',fillColor:'#d88132',fillOpacity:.8,className:'campus-nearby-subway-exit'}));labelCandidates.push({name:a.name.replace('번출구','번 출구'),center,className:'campus-subway-exit-label',priority:3,minZoom:18});}
   for(const p of near.landmarks||[]){const point=ll(p.coordinate);map._campusStationBounds.extend(point);layer.addLayer(L.circleMarker(point,{pane:'campus-nearby',interactive:false,radius:5,color:'#fff',weight:1.5,fillColor:'#147d65',fillOpacity:1,className:'campus-nearby-landmark'}));labelCandidates.push({name:p.name,center:point,className:'campus-subway-exit-label',priority:1,minZoom:16});}
   if(near.coverage?.radiusM===800&&Array.isArray(near.coverage.center)){const [lat,lng]=ll(near.coverage.center),dy=near.coverage.radiusM/111195,dx=dy/Math.cos(lat*Math.PI/180);map._campusRadiusBounds=L.latLngBounds([lat-dy,lng-dx],[lat+dy,lng+dx]);}
  }
  const spaceStyle={PLAZA:{color:'#ab936a',fillColor:'#f2e5c5'},SPORTS_FIELD:{color:'#739b7f',fillColor:'#c5dfbc'},SPORTS_COURT:{color:'#659593',fillColor:'#c5e2df'}};
  for(const a of data.publicSpaces||[]){
   if(a.routingEligible!==false||a.geometry?.type!=='Polygon'||!spaceStyle[a.kind])continue;
   const style=spaceStyle[a.kind];const polygon=L.geoJSON(a.geometry,{pane:'campus-reference',interactive:false,style:{className:'campus-reference-public-space',weight:1.5,fillOpacity:.85,...style}});layer.addLayer(polygon);
   if(polygon.getBounds().isValid())labelCandidates.push({name:a.name,center:polygon.getBounds().getCenter(),className:'campus-reference-space-label',priority:a.kind==='SPORTS_COURT'?1:0,minZoom:a.kind==='SPORTS_COURT'?17.75:15.75});
  }
  for(const f of data.footprints||[])if(f.geometry){
   const polygon=L.geoJSON(f.geometry,{pane:'campus-reference',interactive:false,style:{className:'campus-reference-building',color:'#8fa8a9',weight:1.15,fillColor:'#d9e5e5',fillOpacity:.88}});layer.addLayer(polygon);
   if(f.name&&polygon.getBounds().isValid()){
    const b=polygon.getBounds(),size=(b.getNorth()-b.getSouth())*(b.getEast()-b.getWest());
    labelCandidates.push({name:f.name,center:b.getCenter(),className:'campus-reference-label',priority:2,area:size,minZoom:15.5});
   }
  }
  // Static label candidates are laid out by priority. Retain tooltip instances
  // and only change visibility/offset when the zoom or viewport changes.
  const ordered=labelCandidates.sort((a,b)=>a.priority-b.priority||((b.area??0)-(a.area??0))||a.name.localeCompare(b.name));
  for(const a of ordered)a.width=Math.max(26,Array.from(a.name).reduce((n,c)=>n+(/[ᄀ-퟿]/.test(c)?11:6),0)+10);
  let labelFrame=0;
  const syncLabels=()=>{
   if(!layer.hasLayer(labels))layer.addLayer(labels);
   const zoom=map.getZoom(),viewport=map.getSize(),occupied=[],visible=new Set();
   for(const a of ordered){
    if(zoom<a.minZoom)continue;const p=map.latLngToContainerPoint(a.center),width=a.width,height=18;
    if(p.x<4||p.x>viewport.x-4||p.y<4||p.y>viewport.y-4)continue;
    const candidates=a.priority<=0?[[0,0],[0,-20],[0,20],[0,-38],[0,38]]:[[0,0]];
    for(const [dx,dy] of candidates){
     const rect={left:p.x+dx-width/2,right:p.x+dx+width/2,top:p.y+dy-height/2,bottom:p.y+dy+height/2};
     if(rect.left<0||rect.right>viewport.x||rect.top<0||rect.bottom>viewport.y||occupied.some(b=>rect.left<b.right&&b.left<rect.right&&rect.top<b.bottom&&b.top<rect.bottom))continue;
     occupied.push(rect);visible.add(a);
     if(!a.tooltip){a.tooltip=L.tooltip({pane:'campus-reference-labels',permanent:true,direction:'center',offset:L.point(dx,dy),className:a.className,interactive:false}).setLatLng(a.center).setContent(displayText(a.name));a.offset=[dx,dy];}
     else if(a.offset[0]!==dx||a.offset[1]!==dy){a.offset=[dx,dy];a.tooltip.options.offset=L.point(dx,dy);if(labels.hasLayer(a.tooltip)&&map.hasLayer(a.tooltip))a.tooltip.update();}
     if(!labels.hasLayer(a.tooltip))labels.addLayer(a.tooltip);break;
    }
   }
   for(const a of ordered)if(a.tooltip&&!visible.has(a)&&labels.hasLayer(a.tooltip))labels.removeLayer(a.tooltip);
  };
  const schedule=()=>{if(!labelFrame)labelFrame=requestAnimationFrame(()=>{labelFrame=0;syncLabels();});};
  map.on('zoomend moveend resize',schedule);syncLabels();
  const referencePaths={WALK:[],STAIRS:[]};
  for(const p of data.paths||[]){const pts=p.coordinates?.map(([lng,lat])=>[lat,lng]);if(!Array.isArray(pts)||pts.length<2||!pts.every(finitePoint))continue;referencePaths[p.kind==='STAIRS'?'STAIRS':'WALK'].push(pts);}
  // Leaflet multi-polyline produces independent SVG subpaths, never one
  // connected line. Only two display elements are needed.
  for(const [kind,lines] of Object.entries(referencePaths))if(lines.length)layer.addLayer(L.polyline(lines,{pane:'campus-reference',interactive:false,className:'campus-reference-route',color:'#7c9b99',weight:kind==='STAIRS'?2:2.5,opacity:.76,dashArray:kind==='STAIRS'?'2 4':'5 5'}));
  const host=map.getContainer();const fit=host.querySelector('.campus-fit-control');if(fit)fit.disabled=false;const stations=host.querySelector('.campus-stations-control');if(stations)stations.disabled=!map._campusStationBounds?.isValid();const radius=host.querySelector('.campus-radius-control');if(radius)radius.disabled=!map._campusRadiusBounds?.isValid();host.dataset.referenceRadiusM=String(data.surrounding?.coverage?.radiusM||0);host.dataset.referenceLandmarks=String(data.surrounding?.landmarks?.length||0);host.dataset.referenceNearbyRoads=String(Object.values(data.surrounding?.roads||{}).reduce((sum,r)=>sum+r.length,0));host.dataset.referenceStations=String(new Set((data.surrounding?.stations||[]).map(a=>a.name)).size);host.dataset.referenceStatus='REFERENCE_ONLY';host.dataset.referenceFootprints=String(data.footprints?.length||0);host.dataset.referencePaths=String(data.paths?.length||0);host.dataset.referencePublicSpaces=String(data.publicSpaces?.length||0);
 }catch{map.getContainer().dataset.referenceStatus='UNAVAILABLE';}
}
const byMap=new WeakMap();
const finitePoint=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=90&&Math.abs(p[1])<=180;
function displayText(value){const s=document.createElement('span');s.textContent=String(value??'');return s;}

/**
 * Render reviewed snapshot geometry only. Never derive a straight path from
 * endpoints, use survey candidates, or turn an unlinked POI into a route.
 */
export function renderCampusBase(map,tables,{passivePois=false,referenceOnly=false}={}){
  let entry=byMap.get(map);
  if(!entry){entry={base:L.layerGroup().addTo(map),labels:L.layerGroup(),labelsVisible:false};byMap.set(map,entry);
    map.on('zoomend',()=>{const show=map.getZoom()>=18;if(show!==entry.labelsVisible){entry.labelsVisible=show;if(show)entry.labels.addTo(map);else entry.labels.removeFrom(map);}});
  }
  entry.base.clearLayers();entry.labels.clearLayers();
  let paths=0,buildings=0,zones=0,pois=0,areas=0;
  // All layers are local. Use a dedicated lower pane so selection and the
  // active route are unambiguous even when the network has many branches.
  for(const b of tables.buildings||[]){
    if(!b.footprint||!['Polygon','MultiPolygon'].includes(b.footprint.type))continue;
    const layer=L.geoJSON(b.footprint,{pane:'campus-base',interactive:false,style:{className:'campus-base-building',color:'#8599a3',weight:1.25,fillColor:'#cfdcdc',fillOpacity:.85}});
    entry.base.addLayer(layer);buildings++;
    if(b.name&&layer.getBounds().isValid()){
      // Display-only center; never an entrance or navigation coordinate.
      const tooltip=L.tooltip({pane:'campus-labels',permanent:true,direction:'center',className:'campus-building-label',opacity:.95,interactive:false}).setLatLng(layer.getBounds().getCenter()).setContent(displayText(b.name));
      entry.labels.addLayer(tooltip);
    }
  }
  const approvedPaths={walk:[],stairs:[]};
  for(const e of tables.outdoor_edges||[]){
    const p=e.path_points;if(!Array.isArray(p)||p.length<2||!p.every(finitePoint))continue;
    approvedPaths[e.type==='stairs'?'stairs':'walk'].push(p);paths++;
  }
  for(const [kind,lines] of Object.entries(approvedPaths))if(lines.length)entry.base.addLayer(L.polyline(lines,{pane:'campus-base',className:'campus-base-route',interactive:false,color:kind==='stairs'?'#aa8453':advisoryView?'#278b7c':'#627e86',weight:kind==='stairs'?3:4,opacity:.9,dashArray:kind==='stairs'?'3 4':advisoryView?'8 3':null,lineJoin:'round',lineCap:'round'}));
  for(const a of tables.outdoor_walkable_areas||[]){
    if(!a.polygon||a.polygon.type!=='Polygon')continue;
    const layer=L.geoJSON(a.polygon,{pane:'campus-base',interactive:false,style:{className:'campus-walkable-area',color:'#278a68',weight:1.5,fillColor:'#a4dcc1',fillOpacity:.30,dashArray:'4 3'}});entry.base.addLayer(layer);areas++;
  }
  for(const z of tables.construction_zones||[]){
    if(!z.geometry||!['Polygon','MultiPolygon'].includes(z.geometry.type))continue;
    const layer=L.geoJSON(z.geometry,{pane:'campus-base',interactive:false,style:{className:'campus-base-closure',color:'#b82525',weight:2,dashArray:'6 5',fillColor:'#e45858',fillOpacity:.20}});entry.base.addLayer(layer);zones++;
    if(z.name&&layer.getBounds().isValid())entry.labels.addLayer(L.tooltip({pane:'campus-labels',permanent:true,direction:'center',className:'campus-construction-label',interactive:false}).setLatLng(layer.getBounds().getCenter()).setContent(displayText(z.name+' · 통행 제한')));
  }
  if(passivePois)for(const p of tables.outdoor_pois||[]){
    if(!finitePoint([p.lat,p.lng]))continue;
    const c=p.poi_kind==='CAFE'?'#7c53a2':p.poi_kind==='BUILDING_ENTRY'?'#247a84':'#4e7b53';
    const layer=L.circleMarker([p.lat,p.lng],{pane:'campus-base',className:'campus-base-poi',interactive:false,radius:5,color:'white',weight:1.5,fillColor:c,fillOpacity:.95});entry.base.addLayer(layer);pois++;
  }
  const show=map.getZoom()>=18;
  if(show!==entry.labelsVisible){entry.labelsVisible=show;if(show)entry.labels.addTo(map);else entry.labels.removeFrom(map);}
  const host=map.getContainer(),status=host.querySelector('.campus-map-data-status');
  if(status)status.textContent=advisoryView?advisoryMessage+' · '+paths+'개 구간':referenceOnly?'DB 미연결 · 참고 지도만 표시 · 경로 안내 불가':(staticRelease?'정적 지도 · 실시간 미연동 · ':'')+(paths?'등록된 보행 구간 '+paths+'개 · 개방 영역 '+areas+'개 · 회색 점선은 참고용':'승인된 실외 보행 구간 없음 · 개방 영역 '+areas+'개 · 회색 점선은 참고용');
  host.dataset.campusDataMode=advisoryView?'OSM_ADVISORY':referenceOnly?'REFERENCE_ONLY':staticRelease?'STATIC_APPROVED_EXPORT':'LOCAL_POSTGRESQL';host.dataset.campusBasePaths=String(paths);host.dataset.campusBaseBuildings=String(buildings);host.dataset.campusBaseZones=String(zones);host.dataset.campusBasePois=String(pois);host.dataset.campusBaseAreas=String(areas);
  return {paths,buildings,zones,pois,areas};
}
