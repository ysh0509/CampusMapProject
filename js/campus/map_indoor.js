/**
 * map_indoor.js
 * 내부 지도 관련 로직을 담당하는 모듈
 * v3.0.7
 */


/* =========================================================
   IMPORT
========================================================= */
import {staticRelease,releaseBytes} from './runtime-mode.js';
import {attachTemporaryAreaPoint} from './walkable-areas.js';
import { findRoute } from './pathfinder.js';
import { buildRoutingGraph } from './graph_manager.js';
import { routeArcAt } from './route_metrics.js';
import { loadPublicCampusSnapshot, subscribeCampusSnapshot, referenceOnlyMessage, floorDisplayLabel, compareFloorLabels } from './local-data.js';

/* =========================================================
   MAP
========================================================= */
const map = L.map('map', {
  crs: L.CRS.Simple,
  zoomControl: true,
  fadeAnimation: true
});

let imageLayer = null,staticObjectUrl=null,floorLoadEpoch=0;
window.addEventListener('pagehide',()=>{if(staticObjectUrl)URL.revokeObjectURL(staticObjectUrl);},{once:true});

/* =========================================================
   GLOBAL STATE
========================================================= */
let mode = 'guide';
let buildings = [];
let floors = [];
let indoorEdges = [];
let walkableAreas=[];let mapPickMode=null;let temporarySelections={start:null,end:null};
let nodes = [];
let allNodes = [];
let currentBuilding = null;
let currentFloorId = null;
let selectedMode = 'optimal';
let nodeStatusMap = new Map();
let indoorGraph = null;
let snapshotRevision=null;
let routeLines = [];
let routeNodeMarkers = [];
let floorRouteSteps = [];
let currentFloorStepIndex = 0;

/* =========================================================
   UI ELEMENTS
========================================================= */
const heroSection = document.getElementById('hero-section');
const mainContent = document.getElementById('main-content');
const btnStart = document.getElementById('btn-start');
const btnMap = document.getElementById('btn-map');

const guidePanel = document.getElementById('guidePanel');
const routePanel = document.getElementById('routePanel'); // HTML 구조상 sidebar 내부에 포함되거나 별도 관리
const buildingSel = document.getElementById('buildingSel');
const floorSel = document.getElementById('floorSel');
const enterMap = document.getElementById('enterMap');
const buildingMini = document.getElementById('buildingMini');
const floorMini = document.getElementById('floorMini');
const closeRoutePanel = document.getElementById('closeRoutePanel');
const mobileSheetHandle = document.getElementById('mobileSheetHandle');
const startFloor = document.getElementById('startFloor');
const endFloor = document.getElementById('endFloor');
const startNode = document.getElementById('startNode');
const endNode = document.getElementById('endNode');
const runRouteBtn = document.getElementById('runRoute');
const nextFloorBtn = document.getElementById('nextFloorBtn');
const floorOverlay = document.getElementById('floorOverlay');

/* =========================================================
   INIT & TRANSITION
========================================================= */
init();

async function init() {
  try {
    const initial=await loadPublicCampusSnapshot();applyIndoorSnapshot(initial);
    fillSelect(buildingSel,buildings);
    fillSelect(buildingMini,buildings);
    fillFloorSelectByBuilding(buildingSel.value,floorSel);
    bindEvents();showGuide();if(initial.referenceOnly){enterMap.disabled=true;runRouteBtn.disabled=true;const el=document.getElementById('statusText');if(el)el.textContent=referenceOnlyMessage;}else await acceptIndoorHandoff();
    subscribeCampusSnapshot(snapshot=>{
      const was=snapshotRevision;
      applyIndoorSnapshot(snapshot);
      runRouteBtn.disabled=Boolean(snapshot.referenceOnly);enterMap.disabled=Boolean(snapshot.referenceOnly);
      if(snapshot.referenceOnly||was==='reference-only'){fillSelect(buildingSel,buildings);fillSelect(buildingMini,buildings);fillFloorSelectByBuilding(buildingSel.value,floorSel);}
      if(snapshot.referenceOnly){++floorLoadEpoch;currentBuilding=null;currentFloorId=null;nodes=[];clearAllRouteData();loadImage(null);localStorage.removeItem('indoorRoute');showGuide();const el=document.getElementById('statusText');if(el)el.textContent=referenceOnlyMessage;return;}
      if(was==='reference-only'){showGuide();const el=document.getElementById('statusText');if(el)el.textContent='로컬 DB 연결 복구 · 건물과 층을 선택하세요';}
      if(was!==snapshotRevision&&floorRouteSteps.length){
        clearRoute();floorRouteSteps=[];nextFloorBtn.classList.add('hidden');
        const el=document.getElementById('statusText');if(el)el.textContent='경로 상태 변경 · 다시 탐색하세요';
      }
    },()=>{},{publicView:true,initial});
  }
  catch(e){const el=document.getElementById('statusText');if(el)el.textContent='로컬 데이터 조회 실패';console.error(e);}
}

/**
 * Hero Section에서 메인 대시보드로의 고급 전환
 */
async function startService() {
  if (heroSection) heroSection.classList.add('fade-out');
  
  setTimeout(async () => {
    if (mainContent) mainContent.classList.add('fade-in');
    
    // 지도가 나타난 직후 크기 재조정
    setTimeout(() => {
      if (map) map.invalidateSize();
    }, 600);
  }, 1000);
}

/* =========================================================
   VIEW CONTROL
========================================================= */
function showGuide() {
  guidePanel.classList.remove('hidden');
  routePanel.classList.add('hidden');
}

function showMapUI() {
  guidePanel.classList.add('hidden');
  routePanel.classList.remove('hidden');
  if (window.matchMedia('(max-width: 820px)').matches) {
    setMobilePanelExpanded(false);
  }
  const statusText = document.getElementById('statusText');
  if (statusText) statusText.textContent = '실내 지도 탐색 중';
}

function setMobilePanelExpanded(expanded) {
  if (!routePanel || !window.matchMedia('(max-width: 820px)').matches) return;
  routePanel.classList.toggle('mobile-collapsed', !expanded);
  mobileSheetHandle?.setAttribute('aria-expanded', String(expanded));
  mobileSheetHandle?.setAttribute('aria-label', expanded ? '경로 패널 접기' : '경로 패널 펼치기');
  setTimeout(() => map.invalidateSize(), 320);
}

/* =========================================================
   LOAD (기존 로직 완벽 보존)
========================================================= */
function applyIndoorSnapshot(snapshot){
  const tables=snapshot.tables;
  buildings=[...tables.buildings].sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  floors=[...tables.floors].sort(compareFloorLabels);
  allNodes=tables.indoor_nodes;indoorEdges=tables.indoor_edges;walkableAreas=tables.walkable_areas||[];indoorGraph=null;
  temporarySelections={start:null,end:null};mapPickMode=null;for(const select of [startNode,endNode])for(const opt of [...(select?.options||[])])if(opt.dataset.temporary)opt.remove();
  snapshotRevision=snapshot.snapshotETag??null;
  nodeStatusMap=new Map(tables.node_status.filter(r=>r.node_scope==='indoor')
    .map(r=>[String(r.node_id),String(r.last_congestion_level||'').toUpperCase()]));
}

/* =========================================================
   SELECT HELPERS
========================================================= */
function fillSelect(sel, list) {
  if(!sel) return;
  sel.innerHTML = '<option value="">선택</option>';
  list.forEach(v => {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = v.name;
    sel.appendChild(opt);
  });
}

function fillFloorSelectByBuilding(buildingId, sel) {
  if(!sel) return;
  sel.innerHTML = '<option value="">층 선택</option>';
  if (!buildingId) return;
  floors.filter(f => String(f.building_id) === String(buildingId)).forEach(f => {
    const opt = document.createElement('option');
    opt.value = f.id;
    opt.textContent = floorDisplayLabel(f);
    sel.appendChild(opt);
  });
}

function fillNodeSelectByFloor(floorId, sel) {
  if(!sel) return;
  sel.innerHTML = '<option value="">노드 선택</option>';
  if (!floorId) return;
  allNodes.filter(n => String(n.floor_id) === String(floorId)).filter(n => String(n.name || '').trim() !== '').forEach(n => {
    const opt = document.createElement('option');
    opt.value = n.id;
    opt.textContent = n.name;
    sel.appendChild(opt);
  });
}

/* =========================================================
   EVENTS
========================================================= */
function bindEvents() {
  // [추가] Hero 버튼 연동
  if (btnStart) btnStart.onclick = startService;
  if (btnMap) btnMap.onclick = () => { window.location.href = new URL('../../html/campus/map_outdoor.html',import.meta.url).href; };

  // 1. 가이드 패널: 지도 진입
  enterMap.onclick = async () => {
    if (!buildingSel.value || !floorSel.value) {
      alert('건물 및 층을 선택하세요.');
      return;
    }
    currentBuilding = String(buildingSel.value);
    currentFloorId = String(floorSel.value);
    showMapUI();
    await loadFloorAnimated();
    fillFloorSelectByBuilding(currentBuilding, startFloor);
    fillFloorSelectByBuilding(currentBuilding, endFloor);
    buildingMini.value = currentBuilding;
    fillFloorSelectByBuilding(currentBuilding, floorMini);
    floorMini.value = currentFloorId;
  };

  buildingSel.onchange = () => fillFloorSelectByBuilding(buildingSel.value, floorSel);

  // 3. 우측 패널 내 건물/층 변경 (위치 설정 영역)
  buildingMini.onchange = () => {
    // 건물이 바뀌면 해당 건물의 층 목록을 floorMini에 다시 채움
    fillFloorSelectByBuilding(buildingMini.value, floorMini);
  };

  floorMini.onchange = async () => {
    // [핵점] 위치가 바뀌면 다음 단계 순서로 진행
    
    // STEP 1: 기존 경로 및 시각적 데이터 삭제
    clearAllRouteData(); 

    // STEP 2: 현재 상태 업데이트
    currentBuilding = String(buildingMini.value); // 건물을 명시적으로 업데이트
    currentFloorId = String(floorMini.value);

    // STEP 3: [핵심] 바뀐 건물/층에 맞춰 출발/도착지 드롭다운 재생성
    // 1) 출발지/도착지의 '층' 목록을 현재 건물에 맞게 업데이트
    fillFloorSelectByBuilding(currentBuilding, startFloor);
    fillFloorSelectByBuilding(currentBuilding, endFloor);

    // 2) (선택 사항) 만약 현재 층이 출발지/도착지 층과 같다면 노드 목록까지 즉시 업데이트할 수 있음
    // 여기서는 사용자가 직접 층을 선택하도록 유도하기 위해 노드 목록은 비워둡니다.
    fillNodeSelectByFloor(null, startNode); 
    fillNodeSelectByFloor(null, endNode);

    // STEP 4: 새로운 층 평면도 로드
    await loadFloorAnimated();
  };

  closeRoutePanel.onclick = () => {
    if (window.matchMedia('(max-width: 820px)').matches) {
      setMobilePanelExpanded(false);
      return;
    }
    routePanel.classList.add('hidden');
    guidePanel.classList.remove('hidden');
  };

  mobileSheetHandle?.addEventListener('click', () => {
    setMobilePanelExpanded(routePanel.classList.contains('mobile-collapsed'));
  });

  let sheetTouchStartY = null;
  routePanel.addEventListener('touchstart', event => {
    sheetTouchStartY = event.touches[0]?.clientY ?? null;
  }, { passive: true });
  routePanel.addEventListener('touchend', event => {
    if (sheetTouchStartY == null) return;
    const endY = event.changedTouches[0]?.clientY ?? sheetTouchStartY;
    const delta = endY - sheetTouchStartY;
    sheetTouchStartY = null;
    if (Math.abs(delta) < 45) return;
    setMobilePanelExpanded(delta < 0);
  }, { passive: true });
  startNode.onchange=()=>{if(!startNode.selectedOptions[0]?.dataset.temporary){temporarySelections.start=null;indoorGraph=null;}};
  endNode.onchange=()=>{if(!endNode.selectedOptions[0]?.dataset.temporary){temporarySelections.end=null;indoorGraph=null;}};
  startFloor.onchange = () => {temporarySelections.start=null;indoorGraph=null;fillNodeSelectByFloor(startFloor.value,startNode);};
  endFloor.onchange = () => {temporarySelections.end=null;indoorGraph=null;fillNodeSelectByFloor(endFloor.value,endNode);};
  for(const which of ['start','end']){
    const btn=document.getElementById('pick-'+which+'-on-map');
    btn?.addEventListener('click',()=>{const el=document.getElementById('statusText');if(!walkableAreas.some(a=>String(a.floor_id)===String(currentFloorId))){if(el)el.textContent='현재 층에 승인된 개방형 보행 영역이 없습니다.';return;}mapPickMode=which;if(el)el.textContent=(which==='start'?'출발':'도착')+' 위치를 승인된 보행 영역 안에서 선택하세요.';});
  }
  map.on('click',e=>{
    if(!mapPickMode)return;
    const which=mapPickMode,point={floorId:currentFloorId,x:e.latlng.lng,y:e.latlng.lat,key:which};
    const other=which==='start'?'end':'start';let base={indoor_nodes:allNodes,indoor_edges:indoorEdges,walkable_areas:walkableAreas};
    if(temporarySelections[other]){const prev=attachTemporaryAreaPoint(base,temporarySelections[other]);if(prev)base=prev.tables;}
    const picked=attachTemporaryAreaPoint(base,point),el=document.getElementById('statusText');if(!picked){if(el)el.textContent='이 위치는 승인된 개방형 영역 내부가 아니거나 장애물 영역입니다.';return;}
    temporarySelections[which]=point;indoorGraph=null;mapPickMode=null;
    const floorSelect=which==='start'?startFloor:endFloor,nodeSelect=which==='start'?startNode:endNode;
    floorSelect.value=currentFloorId;fillNodeSelectByFloor(currentFloorId,nodeSelect);
    if(![...nodeSelect.options].some(o=>String(o.value)===String(picked.nodeId))){const opt=new Option('지도 선택 위치',picked.nodeId);opt.dataset.temporary='true';nodeSelect.append(opt);}
    nodeSelect.value=picked.nodeId;if(el)el.textContent=(which==='start'?'출발':'도착')+' 위치 선택 완료';
  });

  document.querySelectorAll('.modeBtn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.modeBtn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      selectedMode = btn.dataset.mode;
    };
  });

  runRouteBtn.onclick = async () => {
    const startId = startNode.value ? 'in_'+startNode.value : '';
    const endId = endNode.value ? 'in_'+endNode.value : '';

    if (!startId || !endId) {
      alert('출발지/도착지를 선택하세요.');
      return;
    }

    const graphObj = buildGraphObj();
  
    // 1. selectedMode가 'avoid_stairs' 인지 정확히 확인 (pathfinder.js의 COST_MODE 키값과 일치해야 함)
    // pathfinder.js에는 'stairs_avoid'라고 되어 있음! 
    // 만약 UI의 버튼 data-mode가 'avoid_stairs'라면 키값이 불일치함.
    const modeToUse = selectedMode === 'avoid_stairs' ? 'stairs_avoid' : selectedMode === 'shortest' ? 'fastest' : selectedMode;

    const route = findRoute(graphObj, startId, endId, modeToUse);

    // 2. 경로를 못 찾았을 경우 (계단 회피 모드에서 계단만 있는 경우 등)
    if (!route.found || route.path.length === 0) {
      alert('해당 모드로는 경로를 찾을 수 없습니다. (계단이 포함되어 있을 수 있습니다.)');
      return;
    }

    // 3. 경로가 있다면 정상 진행
    buildFloorRouteSteps(route);

    if (!floorRouteSteps.length) {
      alert('표시 가능한 경로가 없습니다.');
      return;
    }

    currentFloorStepIndex = 0;
    if (floorRouteSteps.length > 1) {
      nextFloorBtn.classList.remove('hidden');
    } else {
      nextFloorBtn.classList.add('hidden');
    }

    await goNextFloorStep();
  };

  nextFloorBtn.onclick = async () => await goNextFloorStep();

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    clearRoute();
    clearRouteNodeMarkers();
    nextFloorBtn.classList.add('hidden');
    floorOverlay.classList.add('hidden');
    floorRouteSteps = [];
    currentFloorStepIndex = 0;
  });
}

/* =========================================================
   FLOOR LOAD (기존 로직 유지)
========================================================= */
async function loadFloorAnimated() {
  if (imageLayer) imageLayer.setOpacity(0);
  const loaded=await loadFloor();
  if (loaded&&imageLayer) imageLayer.setOpacity(1);return loaded;
}

async function loadFloor() {
  const epoch=++floorLoadEpoch,floorId=currentFloorId;
  const floor = floors.find(f => String(f.id) === String(floorId));
  if (!floor) return false;
  let url=floor.map_image_url,objectUrl=null;
  if(staticRelease&&url){try{
    const file='map-data/floors/'+floor.reconstruction_id+'.svg';
    const bytes=await releaseBytes(file);objectUrl=URL.createObjectURL(new Blob([bytes],{type:'image/svg+xml'}));url=objectUrl;
  }catch(error){if(epoch===floorLoadEpoch){loadImage(null);clearRoute();clearRouteNodeMarkers();document.getElementById('statusText').textContent=error.message;}return false;}}
  if(epoch!==floorLoadEpoch){if(objectUrl)URL.revokeObjectURL(objectUrl);return false;}
  if(staticObjectUrl)URL.revokeObjectURL(staticObjectUrl);
  staticObjectUrl=objectUrl;loadImage(url);
  nodes = allNodes.filter(n => String(n.floor_id) === String(floorId));
  renderNodes();return true;
}

function loadImage(url) {
  if (imageLayer) map.removeLayer(imageLayer);
  const bounds = [[0, 0], [1000, 1000]];
  imageLayer = url ? L.imageOverlay(url, bounds, { opacity: 0 }).addTo(map) : null;
  map.fitBounds(bounds);
}

function renderNodes() {
  clearRouteNodeMarkers();
  nodes.forEach(n => {
    const name = String(n.name || '').trim();
    if (!name) return;
    const level = levelOfNode(n.id);
    const color = level === 'HIGH' ? '#ef4444' : '#111827';
    const marker = L.circleMarker([n.y, n.x], { radius: 5, color, fillColor: color, fillOpacity: 0.9 }).addTo(map);
    marker.bindTooltip(name);
    routeNodeMarkers.push(marker);
  });
}

function clearAllRouteData() {
  temporarySelections={start:null,end:null};mapPickMode=null;indoorGraph=null;
  // 1. 지도 데이터 삭제
  clearRoute();
  clearRouteNodeMarkers();
  
  // 2. 경로 단계 및 인덱스 초기화
  floorRouteSteps = [];
  currentFloorStepIndex = 0;
  
  // 3. UI 초기화
  if (nextFloorBtn) nextFloorBtn.classList.add('hidden');
  if (floorOverlay) floorOverlay.classList.add('hidden');

  // 4. 출발/도착지 입력란 초기화 (이전 데이터 잔상 제거)
  if (startFloor) startFloor.innerHTML = '<option value="">선택</option>';
  if (endFloor) endFloor.innerHTML = '<option value="">선택</option>';
  if (startNode) startNode.innerHTML = '<option value="">선택</option>';
  if (endNode) endNode.innerHTML = '<option value="">선택</option>';
}



/* =========================================================
   GRAPH / ROUTE LOGIC (기존 로직 유지)
========================================================= */
function buildGraphObj() {
  if(indoorGraph)return indoorGraph;
  let tables={indoor_nodes:allNodes,indoor_edges:indoorEdges,walkable_areas:walkableAreas};
  for(const which of ['start','end'])if(temporarySelections[which]){
    const next=attachTemporaryAreaPoint(tables,temporarySelections[which]);if(next)tables=next.tables;
  }
  return indoorGraph=buildRoutingGraph(tables,{indoorOnly:true,snapshotRevision});
}

// Keep same-floor arc IDs, including visits to the same floor at separate
// points in the route. Cross-floor arc identity is retained in the step's
// incoming connector; a vertical link has no fabricated planar geometry.
function buildFloorRouteSteps(route, append=false) {
  if(!append)floorRouteSteps=[];
  const graph=buildGraphObj();
  let current=null;
  for(let i=0;i<route.path.length;i+=1){
    const id=route.path[i],node=graph.nodeMap.get(id);
    if(!node){floorRouteSteps=[];return;}
    const floorId=String(node.floor_id);
    const arc=i>0?routeArcAt(route,graph,i-1):null;
    if(i>0&&!arc){floorRouteSteps=[];return;}
    if(!current||current.floorId!==floorId){
      current={floorId,nodes:[],arcIds:[],incomingArcId:arc?.arcId??null,graphRevision:route.graphRevision??null};
      floorRouteSteps.push(current);
    }else if(arc){current.arcIds.push(arc.arcId);}
    current.nodes.push(id);
  }
}

async function acceptIndoorHandoff(){
  const saved=localStorage.getItem('indoorRoute');
  if(!saved)return;
  localStorage.removeItem('indoorRoute');
  let segments;
  try{segments=JSON.parse(saved);}catch{return;}
  const graph=buildGraphObj();
  if(!Array.isArray(segments)||!segments.length||segments.some(seg=>seg?.type!=='indoor'||!Array.isArray(seg.nodes)||seg.nodes.length<2||!Array.isArray(seg.arcIds)||seg.arcIds.length!==seg.nodes.length-1||seg.arcIds.some((_,i)=>!routeArcAt({path:seg.nodes,arcIds:seg.arcIds,graphRevision:seg.graphRevision},graph,i))))return;
  floorRouteSteps=[];
  for(const seg of segments)buildFloorRouteSteps({path:seg.nodes,arcIds:seg.arcIds,graphRevision:seg.graphRevision},true);
  if(!floorRouteSteps.length)return;
  const first=graph.nodeMap.get(floorRouteSteps[0].nodes[0]);
  currentBuilding=String(first.building_id);currentFloorId=String(first.floor_id);
  buildingMini.value=currentBuilding;
  fillFloorSelectByBuilding(currentBuilding,floorMini);
  fillFloorSelectByBuilding(currentBuilding,startFloor);
  fillFloorSelectByBuilding(currentBuilding,endFloor);
  floorMini.value=currentFloorId;
  heroSection?.classList.add('fade-out');mainContent?.classList.add('fade-in');
  showMapUI();map.invalidateSize();currentFloorStepIndex=0;
  if(floorRouteSteps.length>1)nextFloorBtn.classList.remove('hidden');
  await goNextFloorStep();
}

async function goNextFloorStep() {
  if (currentFloorStepIndex >= floorRouteSteps.length) {
    nextFloorBtn.classList.add('hidden');
    return;
  }
  const step = floorRouteSteps[currentFloorStepIndex];
  currentFloorId = String(step.floorId);
  const stepBuilding=buildGraphObj().nodeMap.get(step.nodes[0])?.building_id;
  if(stepBuilding&&String(stepBuilding)!==currentBuilding){
    currentBuilding=String(stepBuilding);buildingMini.value=currentBuilding;
    fillFloorSelectByBuilding(currentBuilding,floorMini);
  }
  floorMini.value = currentFloorId;
  clearRoute();
  clearRouteNodeMarkers();
  if(!await loadFloorAnimated())return;
  await drawFloorStepRoute(step);
  showFloorOverlay(currentFloorId);
  currentFloorStepIndex++;
  if (currentFloorStepIndex >= floorRouteSteps.length) nextFloorBtn.classList.add('hidden');
}

async function drawFloorStepRoute(step) {
  if (!map) return;
  const route=step.nodes;
  const graph=buildGraphObj();
  
  // [추가] 계단 회피 모드인지 확인
  const isAvoidStairsMode=(selectedMode==='avoid_stairs'||selectedMode==='stairs_avoid');

  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i];
    const b = route[i+1];
    const edge=routeArcAt({path:route,arcIds:step.arcIds,graphRevision:step.graphRevision},graph,i);

    if (!edge) continue;
    const from=graph.nodeMap.get(a);
    const to=graph.nodeMap.get(b);
    if (!from || !to || String(from.floor_id) !== currentFloorId || String(to.floor_id) !== currentFloorId) continue;

    // [체크] 계단 회피 모드인데 계단(stairs) 경로가 포함되어 있는지 확인
    // (만약 findPath가 완벽하다면 이 조건에 걸리지 않아야 정상입니다)
    if (isAvoidStairsMode && edge.edgeType === 'stairs') {
      console.warn("⚠️ 경고: 계단 회피 모드임에도 계단 경로가 포함되어 있습니다. 알고리즘을 확인하세요.");
    }

    const coords = [[from.y, from.x]];

    if (edge.path_points && edge.path_points.length) {
      const pts=edge.path_points;
      pts.forEach(p => {
        coords.push(Array.isArray(p) ? [p[1], p[0]] : [p.y, p.x]);
      });
    }
    coords.push([to.y, to.x]);

    const type=edge.edgeType||'walk';
    
    // 색상 로직 유지 (계단은 빨간색, 엘리베이터는 보라색, 나머지는 파란색)
    let color = '#2563eb'; // 기본 walk
    if (type === 'stairs') color = '#ef4444';
    else if (type === 'elevator') color = '#8b5cf6';

    // [UI 개선] 계단 회피 모드일 때 계단 경로가 포함되었다면 점선(dashArray)으로 표시하여 경고 효과 부여
    const lineOptions = {
      color: color,
      weight: 6,
      opacity: 0.96
    };

    if (isAvoidStairsMode && type === 'stairs') {
      lineOptions.dashArray = '10, 10'; // 계단 경로는 점선으로 표시
      lineOptions.opacity = 0.5;       // 좀 더 흐릿하게
    }

    const line = L.polyline(coords, lineOptions).addTo(map);
    routeLines.push(line);
  }
}


function showFloorOverlay(floorId) {
  const floor = floors.find(f => String(f.id) === String(floorId));
  const text=floorDisplayLabel(floor);
  const building=buildings.find(b=>String(b.id)===String(floor?.building_id));
  floorOverlay.textContent = `${building?.name||''} ${text} · 층 이동`.trim();
  floorOverlay.classList.remove('hidden');
  setTimeout(() => floorOverlay.classList.add('hidden'), 1500);
}

function clearRoute() {
  routeLines.forEach(l => map.removeLayer(l));
  routeLines = [];
}

function clearRouteNodeMarkers() {
  routeNodeMarkers.forEach(m => map.removeLayer(m));
  routeNodeMarkers = [];
}

function levelOfNode(nodeId) { return nodeStatusMap.get(String(nodeId)) || null; }
