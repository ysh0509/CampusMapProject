/**
 * navigate.js v3.0.7
 * 캠퍼스 내비게이션 엔진의 핵심 로직을 담당하는 모듈
 * 
 * 주요
 * 1. 외부/내부 노드 선택 로직
 * 2. 층별 scale 반영 및 indoor_edges cost 계산
 * 3. 경로 탐색 알고리즘 실행 (웹 워커 활용)
 * 4. 경로 시각화 및 상세 정보 표시
 * 
 */


import { loadPublicCampusSnapshot, subscribeCampusSnapshot, referenceOnlyMessage, floorDisplayLabel, compareFloorLabels } from './local-data.js';
import { initMap, renderCampusBase } from './map_core.js';
import { loadGraph, makeRoutingWorkerGraph } from './graph_manager.js';
import {buildIndexedRoutingWorkerGraph,indexedTransferList} from './indexed-routing.js';
import {materializeOutdoorRequest,tryOutdoorPoint,outdoorPointIsProtected} from './outdoor-request-selection.js';
import { drawPath, clearPath } from './renderer.js';

const state = {
    graph: null,snapshot:null,
    indoorNodes: [],
    floors: [],
    buildings: [],
    map: null,
    
    // Layers
    outdoorLayer: null,
    indoorLayer: null, 
    
    // View State
    currentView: 'outdoor',
    currentBuildingId: null,
    currentFloorId: null,routeMode:'optimal',
    
    // Selection State (Requirement: External/Internal Switch)
    start: { type: null, id: null }, // type: 'outdoor' | 'indoor'
    end: { type: null, id: null },
    
    // Visuals
    lines: [],
    markers: [],          // Start/End selection markers
    selectionMarkers: [], // Clickable node markers
    
    // Theme
    theme: localStorage.getItem('campus-theme') || 'light'
};

/* =========================================================
   CORE INITIALIZATION
   ========================================================= */

async function init() {
    console.log("🚀 Advanced Navigation Engine Initializing...");
    
    state.map = initMap('map');
    // The reviewed local base is rendered from the same snapshot as routing.

    applyTheme(state.theme);

    try {
        await loadAllData();
        console.log("✅ All Data Loaded");
    } catch (err) {
        console.error("❌ Data Load Error:", err);
        setStatus('❌ 데이터 로드 실패');
    }

    bindEvents();
}

async function loadAllData() {
    const snapshot = await loadPublicCampusSnapshot();
    state.snapshot=snapshot;state.graph = await loadGraph(snapshot);
    state.indoorNodes = snapshot.tables.indoor_nodes;
    state.buildings = snapshot.tables.buildings;
    state.floors = snapshot.tables.floors;
    renderCampusBase(state.map,snapshot.tables,{passivePois:true,referenceOnly:Boolean(snapshot.referenceOnly)});
    initializeWorker();
    subscribeCampusSnapshot(async next=>{const wasReference=Boolean(state.snapshot?.referenceOnly);state.snapshot=next;const request=materializeOutdoorRequest(next,{start:state.start,end:state.end});applyOutdoorRequest(request);state.indoorNodes=next.tables.indoor_nodes;state.buildings=next.tables.buildings;state.floors=next.tables.floors;renderCampusBase(state.map,next.tables,{passivePois:true,referenceOnly:Boolean(next.referenceOnly)});document.getElementById('runRoute').disabled=Boolean(next.referenceOnly);if(next.referenceOnly){resetAll();populateInitialUI();setStatus(referenceOnlyMessage);return;}if(wasReference){populateInitialUI();setStatus('로컬 DB 연결 복구');}if(request.invalid.length)setStatus('지도 변경으로 기존 위치 선택이 해제되었습니다.');if(state.start.id&&state.end.id)await runIntegratedRoute();},()=>{},{publicView:true,initial:snapshot});

    // 초기 데이터 채우기
    populateInitialUI();
    if(snapshot.referenceOnly){document.getElementById('runRoute').disabled=true;setStatus(referenceOnlyMessage);}
}

/* =========================================================
   UI & DROPDOWN LOGIC (Requirement: Building > Floor > Node)
   ========================================================= */

function populateInitialUI() {
    // 1. 건물 선택 채우기
    fillSelect('startBuilding', state.buildings, 'name');
    fillSelect('endBuilding', state.buildings, 'name');
    
    // 2. 전체 건물 목록을 위한 초기화 (필요 시)
}

function fillSelect(elementId, data, keyField) {
    const el = document.getElementById(elementId);
    if (!el) return;
    el.innerHTML = '<option value="">선택하세요</option>';
    data.forEach(item => {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item[keyField];
        el.appendChild(opt);
    });
}

/**
 * [핵심] 층(Floor) 드롭다운 업데이트
 */
function fillFloorSelect(buildingId, targetSelectId) {
    const el = document.getElementById(targetSelectId);
    if (!el) return;
    el.innerHTML = '<option value="">층 선택</option>';
    
    const buildingFloors = state.floors.filter(f => String(f.building_id) === String(buildingId)).sort(compareFloorLabels);
    buildingFloors.forEach(f => {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = floorDisplayLabel(f);
        el.appendChild(opt);
    });
}

/**
 * [핵심] 노드(Node) 드롭다운 업데이트 (Requirement: 공백 제외)
 */
function fillNodeSelect(buildingId, floorId, targetSelectId) {
    const el = document.getElementById(targetSelectId);
    if (!el) return;
    el.innerHTML = '<option value="">노드 선택</option>';

    state.indoorNodes
        .filter(n => 
            String(n.building_id) === String(buildingId) && 
            String(n.floor_id) === String(floorId) &&
            n.name && n.name.trim() !== '' // Requirement 9: 공백 제외
        )
        .forEach(n => {
            const opt = document.createElement('option');
            opt.value = 'in_' + n.id; // Prefix for indoor identification
            opt.textContent = n.name.trim();
            el.appendChild(opt);
        });
}

/* =========================================================
   EVENT BINDING
   ========================================================= */

function bindEvents() {
    // 1. 테마 변경
    document.getElementById('themeBtn')?.addEventListener('click', () => {
        applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    // 2. 출발지 유형 토글 (외부/내부)
    document.querySelectorAll('[id^="startToggle"] .toggle').forEach(el => {
        el.addEventListener('click', (e) => {
            const type = e.currentTarget.dataset.type; // 'outdoor' or 'indoor'
            handleTypeToggle('start', type, e.currentTarget.parentElement);
        });
    });

    // 3. 도착지 유형 토글 (외부/내부)
    document.querySelectorAll('[id^="endToggle"] .toggle').forEach(el => {
        el.addEventListener('click', (e) => {
            const type = e.currentTarget.dataset.type;
            handleTypeToggle('end', type, e.currentTarget.parentElement);
        });
    });

    // 4. 내부 선택 계층형 이벤트 (Requirement 8: 건물 > 층 > 노드)
    document.getElementById('startBuilding')?.addEventListener('change', e => {
        fillFloorSelect(e.target.value, 'startFloorSel');
        state.start.id=null;document.getElementById('startIndoorSel').replaceChildren(new Option('노드 선택',''));
    });
    document.getElementById('startFloorSel')?.addEventListener('change', e => {
        state.start.id=null;fillNodeSelect(document.getElementById('startBuilding').value, e.target.value, 'startIndoorSel');
    });
    document.getElementById('startIndoorSel')?.addEventListener('change', e => {
        const val = e.target.value;
        state.start.id = val || null;
        updateSelectionVisuals();
    });

    document.getElementById('endBuilding')?.addEventListener('change', e => {
        fillFloorSelect(e.target.value, 'endFloorSel');
        state.end.id=null;document.getElementById('endIndoorSel').replaceChildren(new Option('노드 선택',''));
    });
    document.getElementById('endFloorSel')?.addEventListener('change', e => {
        state.end.id=null;fillNodeSelect(document.getElementById('endBuilding').value, e.target.value, 'endIndoorSel');
    });
    document.getElementById('endIndoorSel')?.addEventListener('change', e => {
        const val = e.target.value;
        state.end.id = val || null;
        updateSelectionVisuals();
    });

    // 5. 경로 실행 및 초기화
    document.getElementById('runRoute')?.addEventListener('click', runIntegratedRoute);
    document.getElementById('resetBtn')?.addEventListener('click', resetAll);
    document.querySelectorAll('.modeBtn').forEach(btn=>btn.addEventListener('click',()=>{document.querySelectorAll('.modeBtn').forEach(b=>{b.classList.toggle('active',b===btn);b.setAttribute('aria-pressed',String(b===btn));});state.routeMode=btn.dataset.mode==='avoid_stairs'?'stairs_avoid':btn.dataset.mode;if(state.start.id&&state.end.id)void runIntegratedRoute();}));
    document.getElementById('closeDetail')?.addEventListener('click',()=>document.getElementById('routeDetailCard')?.classList.add('hidden'));
    for(const key of ['start','end']){const input=document.getElementById(key+'Search'),menu=document.getElementById(key+'Dropdown');if(!input||!menu)continue;input.addEventListener('input',()=>{menu.replaceChildren();const query=input.value.trim().toLocaleLowerCase();if(!query||state[key].type!=='outdoor'){menu.classList.add('hidden');return;}const found=[...state.graph.nodeMap.values()].filter(n=>n.type==='outdoor'&&!n.virtual&&String(n.name||'').toLocaleLowerCase().includes(query)).slice(0,12);for(const n of found){const button=document.createElement('button');button.type='button';button.className='search-result';button.textContent=n.name;button.onclick=()=>{selectNode(n.id,key);menu.classList.add('hidden');};menu.append(button);}if(!found.length){const empty=document.createElement('div');empty.className='search-empty';empty.textContent='확인된 위치가 없습니다.';menu.append(empty);}menu.classList.remove('hidden');});input.addEventListener('blur',()=>setTimeout(()=>menu.classList.add('hidden'),150));}


    // 6. 지도 클릭 (Requirement 6: 외부 노드 선택)
    state.map.on('click', e=>{
        if(!state.snapshot)return;const key=state.start.type==='outdoor'&&!state.start.id?'start':state.end.type==='outdoor'&&!state.end.id?'end':null;if(!key)return;
        const point={lng:e.latlng.lng,lat:e.latlng.lat},chosen=tryOutdoorPoint(state.snapshot,{start:state.start,end:state.end},key,point);
        if(chosen){state.start=chosen.selections.start;state.end=chosen.selections.end;applyOutdoorRequest(chosen);const search=document.getElementById(key+'Search');if(search)search.value='개방형 영역 선택 위치';setStatus('개방형 영역 '+(key==='start'?'출발':'도착')+' 위치 선택 완료');return;}
        if(outdoorPointIsProtected(state.snapshot.tables,point)){setStatus('통행 제한 또는 연결이 확인되지 않은 위치입니다.');return;}
        const id=findNearestNode(point.lat,point.lng);if(id){selectNode(id,key);setStatus('가까운 승인 보행 노드 선택');}else setStatus('승인된 개방 영역 또는 등록 위치 가까이에서 선택하세요.');
    });
}

function handleTypeToggle(target, type, container) {
    // UI 업데이트 (Active class)
    container.querySelectorAll('.toggle').forEach(t => t.classList.remove('active'));
    container.querySelector(`[data-type="${type}"]`).classList.add('active');

    // State 업데이트
    state[target].type = type;
    state[target].id = null;state[target].point=null;

    // Indoor UI 표시/숨김
    const indoorBox = document.getElementById(`${target}IndoorBox`);
    if (indoorBox) indoorBox.classList.toggle('hidden', type !== 'indoor');

    // 기존 선택 초기화 및 마커 제거
    resetIndoorSelection(target);refreshOutdoorRequest();
    updateSelectionVisuals();
}

function resetIndoorSelection(target) {
    state[target].id = null;
    const buildingSel = document.getElementById(`${target}Building`);
    const floorSel = document.getElementById(`${target}FloorSel`);
    const nodeSel = document.getElementById(`${target}IndoorSel`);
    if (buildingSel) buildingSel.value = '';
    if (floorSel) floorSel.value = '';
    if (nodeSel) nodeSel.value = '';
}

/* =========================================================
   SELECTION & VISUALIZATION
   ========================================================= */

function selectNode(nodeId, target) {
    state[target].id = nodeId;state[target].point=null;
    state[target].type = 'outdoor'; // Clicked on map implies outdoor
    refreshOutdoorRequest();
    
    // UI Sync (Search boxes)
    const searchInput = document.getElementById(`${target}Search`);
    const node = state.graph.nodeMap.get(Number(nodeId)) || state.graph.nodeMap.get(String(nodeId));
    if (searchInput && node) {
        searchInput.value = node.name || `Node ${nodeId}`;
    }

    updateSelectionVisuals();
}

function updateSelectionVisuals() {
    for(const key of ['start','end']){const n=state[key].id?state.graph?.nodeMap.get(state[key].id):null,el=document.getElementById(key+'Display');if(el)el.textContent=n?(n.name||'지도 선택 위치'):'등록된 위치를 선택하세요';}
    clearMarkers();
    
    // 1. Start Marker
    if (state.start.id) {
        const node = state.graph.nodeMap.get(Number(state.start.id)) || state.graph.nodeMap.get(String(state.start.id));
        if (node?.type==='outdoor') { // Indoor image pixels are never exterior map positions.
            const pos=[node.lat,node.lng];
            addMarker(pos, '#10b981', '출발지');
        }
    }

    // 2. End Marker
    if (state.end.id) {
        const node = state.graph.nodeMap.get(Number(state.end.id)) || state.graph.nodeMap.get(String(state.end.id));
        if (node?.type==='outdoor') { // Indoor image pixels are never exterior map positions.
            const pos=[node.lat,node.lng];
            addMarker(pos, '#f59e0b', '도착지');
        }
    }
}

function addMarker(pos, color, label) {
    const m = L.circleMarker(pos, {
        radius: 10,
        color: '#ffffff',
        fillColor: color,
        fillOpacity: 1,
        weight: 3,bubblingMouseEvents:false
    }).addTo(state.map);
    
    m.bindTooltip(label, { permanent: true, direction: 'top' });
    state.markers.push(m);
}

function clearMarkers() {
    state.markers.forEach(m => state.map.removeLayer(m));
    state.markers = [];
}

function findNearestNode(lat, lng) {
    let minDistance = Infinity;
    let nearestId = null;

    state.graph.nodeMap.forEach((node, id) => {
        if (node.type !== 'outdoor'||node.virtual) return;
        const dist = Math.hypot((node.lat-lat)*111195,(node.lng-lng)*111195*Math.cos(lat*Math.PI/180));
        if (dist < minDistance) {
            minDistance = dist;
            nearestId = id;
        }
    });

    return minDistance <= 12 ? nearestId : null;
}

/* =========================================================
   ROUTING & THEME (Remaining Logic)
   ========================================================= */

let routeWorker=null,requestId=0;
function applyOutdoorRequest(result){requestId++;clearAllVisuals();state.graph=result.graph;for(const key of ['start','end']){state[key].id=result.ids[key];if(result.invalid.includes(key)){state[key].point=null;const input=document.getElementById(key+'Search');if(input)input.value='';}}initializeWorker();updateSelectionVisuals();}
function refreshOutdoorRequest(){if(state.snapshot)applyOutdoorRequest(materializeOutdoorRequest(state.snapshot,{start:state.start,end:state.end}));}

function initializeWorker(){if(!routeWorker){routeWorker=new Worker(new URL('./pathWorker.js',import.meta.url),{type:'module'});routeWorker.onerror=()=>setStatus('경로 계산 오류');}try{const packed=buildIndexedRoutingWorkerGraph(state.graph);routeWorker.postMessage({type:'init',graphObj:packed},indexedTransferList(packed));}catch{routeWorker.postMessage({type:'init',graphObj:makeRoutingWorkerGraph(state.graph)});}}
async function runIntegratedRoute() {
    if(state.snapshot?.referenceOnly){setStatus(referenceOnlyMessage);return;}
    if (!state.graph || !state.start.id || !state.end.id) {setStatus('출발지와 도착지를 모두 설정해주세요.');return;}
    setStatus('🧭 경로 계산 중...');clearAllVisuals();if(!routeWorker)initializeWorker();const rid=++requestId;
    routeWorker.onmessage=e=>{if(e.data.type!=='route-batch-result'||e.data.requestId!==rid||rid!==requestId)return;const result=e.data.results?.[0];if(e.data.error||!result?.found||!result.path?.length){setStatus('경로를 찾을 수 없습니다.');return;}renderResult(result);setStatus('✅ 경로 탐색 완료');};
    routeWorker.postMessage({type:'route-batch',requestId:rid,start:state.start.id,end:state.end.id,modes:[state.routeMode]});
}

function renderResult(result) {
    state.lines=drawPath(state.map,result,state.graph);
    updateRouteDetailCard(result);
    // Automatic View Switch logic can be added here
}

function updateRouteDetailCard(result) {
    const path=result.path;
    const detailCard = document.getElementById('routeDetailCard');
    const content = document.getElementById('routeInfoContent');
    if (!detailCard || !content) return;

    detailCard.classList.remove('hidden');
    content.innerHTML = `
        <div class="detail-item"><span class="label">경로 노드</span><span class="value">${path.length}개 지점</span></div>
        <div class="detail-item"><span class="label">거리</span><span class="value">${Number(result.distanceM).toFixed(1)}m</span></div>
        <div class="detail-item"><span class="label">예상 시간</span><span class="value">${result.estimatedSeconds<60?'1분 미만':Math.ceil(result.estimatedSeconds/60)+'분'}</span></div>
        <div class="detail-item"><span class="label">상태</span><span class="value text-success">최적 경로</span></div>
    `;
}

function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('campus-theme', theme);
}

function resetAll() {
    requestId++;
    state.start = { type: null, id: null };
    state.end = { type: null, id: null };refreshOutdoorRequest();
    
    // Reset UI
    document.querySelectorAll('input[type=text]').forEach(i => i.value = '');
    document.querySelectorAll('select').forEach(s => s.value = '');
    document.querySelectorAll('.toggle').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('[id$="IndoorBox"]').forEach(b => b.classList.add('hidden'));
    
    clearMarkers();
    clearAllVisuals();
    setStatus(state.snapshot?.referenceOnly?referenceOnlyMessage:'🔄 초기화 완료');
}

function clearAllVisuals() {
    clearPath(state.map, state.lines);
    state.lines = [];
    const detailCard = document.getElementById('routeDetailCard');
    if (detailCard) detailCard.classList.add('hidden');
}

function setStatus(msg) {
    const el = document.getElementById('statusText');
    if (el) el.textContent = msg;
}

init();
