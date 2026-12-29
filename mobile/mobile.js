import { loadPublicCampusSnapshot, subscribeCampusSnapshot, floorDisplayLabel, referenceOnlyMessage, advisoryView, advisoryMessage } from '../js/campus/local-data.js';
import { initMap, renderCampusBase } from '../js/campus/map_core.js';
import { loadGraph } from '../js/campus/graph_manager.js';
import {materializeOutdoorRequest,tryOutdoorPoint} from '../js/campus/outdoor-request-selection.js';
import { drawPath, clearPath } from '../js/campus/renderer.js';
// 기존 pathfinder 로직을 가져오기 위해 별도 모듈화 되어있다고 가정하거나 내부 구현
import { findRoute } from '../js/campus/pathfinder.js';

/**
 * [모바일 전용 상태 관리]
 */
const map = initMap('map');
const state = {
    graph: null, snapshot:null, markerLayer:L.layerGroup().addTo(map),
    nodeMap: new Map(),      // 모든 노드의 상세 정보 (id -> data)
    outdoorNodes: [],        // 실외 노드 리스트
    indoorNodes: [],         // 실내 노드 리스트
    buildings: [],           // 건물 리스트
    floors: [], lines: [],
    start: { type: null, id: null, name: '' },
    end: { type: null, id: null, name: '' },
    isMapSelectMode: false,  // 지도에서 직접 선택 중인지 여부
    selectionTarget: 'start' // 'start' 또는 'end'
};

// DOM 요소
const searchInput = document.getElementById('node-search-input');
const suggestionList = document.getElementById('suggestion-list');
const searchSection = document.getElementById('search-section');
const selectionCard = document.getElementById('selection-card');
const startDisplay = document.getElementById('start-display');
const endDisplay = document.getElementById('end-display');
const statusBadge = document.getElementById('status-badge');
const currentModeText = document.getElementById('current-mode-text');
const sheet=document.getElementById('bottom-sheet'),sheetToggle=document.getElementById('sheet-toggle');
function setSheet(expanded){sheet.classList.toggle('expanded',expanded);sheetToggle.setAttribute('aria-expanded',String(expanded));sheetToggle.setAttribute('aria-label',expanded?'검색 패널 접기':'검색 패널 펼치기');}
sheetToggle.addEventListener('click',()=>setSheet(!sheet.classList.contains('expanded')));

/**
 * [1. 초기화]
 */
async function init() {
    try {
        statusBadge.innerText = '데이터 로딩 중...';
        
        // 기존 map_outdoor.js의 init 로직을 모바일용으로 최적화하여 병렬 로드
        const snapshot=await loadPublicCampusSnapshot();
        state.snapshot=snapshot;
        state.graph=await loadGraph(snapshot);
        state.indoorNodes=snapshot.tables.indoor_nodes;
        state.buildings=snapshot.tables.buildings;
        state.floors=snapshot.tables.floors;
        state.outdoorNodes=snapshot.tables.outdoor_nodes;

        // 검색 엔진을 위한 통합 노드 맵 구축
        buildUnifiedNodeMap();
        
        renderCampusBase(map,snapshot.tables,{passivePois:true,referenceOnly:Boolean(snapshot.referenceOnly)});
        setReferenceMode(snapshot.referenceOnly);
        if(advisoryView){searchInput.placeholder='건물 주변 보행 지점, 역 검색';currentModeText.href='../html/campus/map_outdoor.html?source=osm';}
        bindEvents();
        if(advisoryView)map.on('moveend',()=>{if(state.isMapSelectMode)renderSelectionMarkers();});
        subscribeCampusSnapshot(async snapshot=>{
          const wasReference=Boolean(state.snapshot?.referenceOnly);state.snapshot=snapshot;state.indoorNodes=snapshot.tables.indoor_nodes;state.buildings=snapshot.tables.buildings;state.floors=snapshot.tables.floors;state.outdoorNodes=snapshot.tables.outdoor_nodes;buildUnifiedNodeMap();renderCampusBase(map,snapshot.tables,{passivePois:true,referenceOnly:Boolean(snapshot.referenceOnly)});
          const request=materializeOutdoorRequest(snapshot,state);state.graph=request.graph;
          if(snapshot.referenceOnly||request.invalid.length){resetSelection();setReferenceMode(snapshot.referenceOnly);if(!snapshot.referenceOnly)statusBadge.innerText='지도 변경 · 다시 선택하세요';return;}
          for(const key of ['start','end'])state[key].id=request.ids[key];
          if(wasReference)setReferenceMode(false);if(state.isMapSelectMode)renderSelectionMarkers();
          if(state.start.id&&state.end.id)runRoute();
        },()=>{},{publicView:true,initial:snapshot});
        console.log('Mobile System Initialized');
    } catch (e) {
        console.error('Init Error:', e);
        statusBadge.innerText = '초기화 실패';
    }
}

/**
 * [2. 검색 엔진 구축]
 * 모든 노드를 검색하기 쉬운 형태(건물명 + 층 + 노드명)로 인덱싱합니다.
 */
function buildUnifiedNodeMap() {
    state.nodeMap.clear();
    const buildingById=new Map(state.buildings.map(b=>[b.id,b]));
    const floorById=new Map(state.floors.map(f=>[f.id,f]));
    // 실외 노드 인덱싱
    state.outdoorNodes.forEach(node => {
        state.nodeMap.set(`out_${node.id}`, {
            ...node,
            id:`out_${node.id}`,
            type: 'outdoor',
            displayName: node.name || '실외 지점',
            subDisplay: node.description || '캠퍼스 실외'
        });
    });

    // 실내 노드 인덱싱 (건물명/층 정보 결합)
    state.indoorNodes.forEach(node => {
        const building = buildingById.get(node.building_id);
        const floor = floorById.get(node.floor_id);
        
        const bName = building ? building.name : '';
        const fNum = floor ? floorDisplayLabel(floor) : ''; // 간단하게 처리
        const nName = node.name || '';

        state.nodeMap.set(`in_${node.id}`, {
            ...node,
            id:`in_${node.id}`,
            type: 'indoor',
            displayName: nName,
            // 사용자가 요구한 [건물명] [n층] [노드명] 조합
            subDisplay: `${bName} ${fNum} ${nName}`.trim()
        });
    });
}

/**
 * [3. 이벤트 바인딩]
 */
function bindEvents() {
    // 검색어 입력 시 자동완성
    searchInput.addEventListener('input', (e) => {
        const query = e.target.value.trim();
        if (query.length > 0) {
            performSearch(query);
        } else {
            suggestionList.classList.add('hidden');
        }
    });

    // 지도에서 직접 선택 모드 활성화
    document.getElementById('btn-map-select').addEventListener('click', () => {
        if(state.snapshot?.referenceOnly){statusBadge.innerText='DB 미연결 · 참고 지도';return;}
        state.isMapSelectMode=true;state.selectionTarget=state.start.id?'end':'start';renderSelectionMarkers();setSheet(false);
        statusBadge.innerText='승인 노드 또는 개방 영역 선택';
    });

    // 지도 클릭 이벤트 (지도에서 직접 선택 기능)
    map.on('click', (e) => {
        if (!state.isMapSelectMode) return;

        const key=state.selectionTarget;if(!key||!state.snapshot||state.snapshot.referenceOnly)return;
        const chosen=tryOutdoorPoint(state.snapshot,{start:state.start,end:state.end,[key]:{type:'outdoor'}},key,{lng:e.latlng.lng,lat:e.latlng.lat});
        if(!chosen){statusBadge.innerText='승인된 노드 또는 개방 영역을 선택하세요';return;}
        state.graph=chosen.graph;state[key]={...chosen.selections[key],id:chosen.ids[key],name:'지도 선택 위치'};for(const k of ['start','end'])state[k].id=chosen.ids[k];finishSelection(key,'지도 선택 위치');
    });

    // 경로 찾기 실행
    document.getElementById('btn-run-route').addEventListener('click', runRoute);

    // 초기화 버튼
    document.getElementById('btn-reset-selection').addEventListener('click', resetSelection);
}

/**
 * [4. 핵심 기능: 검색 및 선택]
 */
function performSearch(query) {
    const results = [];
    const lowerQuery = query.toLowerCase();

    for (const [id, data] of state.nodeMap.entries()) {
        if (data.displayName.toLowerCase().includes(lowerQuery) || 
            data.subDisplay.toLowerCase().includes(lowerQuery)) {
            results.push({ id, ...data });
        }
        if (results.length > 10) break; // 성능을 위해 최대 10개만
    }

    renderSuggestions(results);
}

function renderSuggestions(list) {
    suggestionList.replaceChildren();
    if (!list.length) {const li=document.createElement('li');li.className='suggestion-item';li.textContent='검색 결과가 없습니다.';suggestionList.append(li);}
    else for (const item of list) {const li=document.createElement('li');li.className='suggestion-item';li.dataset.id=item.id;const info=document.createElement('div');info.className='suggestion-info';const name=document.createElement('span');name.className='suggestion-main';name.textContent=item.displayName;const sub=document.createElement('span');sub.className='suggestion-sub';sub.textContent=item.subDisplay;info.append(name,sub);li.append(info);li.onclick=()=>window.selectNode(item.id,item.displayName);suggestionList.append(li);}
    suggestionList.classList.remove('hidden');
}

// 전역 함수로 노출 (HTML 인라인 onclick 대응)
function setReferenceMode(value){
    const offline=Boolean(value);searchInput.disabled=offline;document.getElementById('btn-map-select').disabled=offline;document.getElementById('btn-run-route').disabled=offline;
    statusBadge.innerText=offline?'DB 미연결 · 참고 지도':advisoryView?'OSM 예상 경로':'준비 완료';
    statusBadge.title=offline?referenceOnlyMessage:advisoryView?advisoryMessage:'승인된 지도 데이터';setSheet(!offline);
    if(offline){state.markerLayer.clearLayers();state.isMapSelectMode=false;}
}
function renderSelectionMarkers(){
    state.markerLayer.clearLayers();if(state.snapshot?.referenceOnly)return;
    const bounds=advisoryView?map.getBounds().pad(.2):null;
    for(const node of state.outdoorNodes){const lat=Number(node.lat),lng=Number(node.lng);if(!Number.isFinite(lat)||!Number.isFinite(lng)||bounds&&!bounds.contains([lat,lng]))continue;
      const id='out_'+node.id,marker=L.circleMarker([lat,lng],{radius:5,weight:1.5,color:'#fff',fillColor:'#176b63',fillOpacity:1,bubblingMouseEvents:false});
      const title=document.createElement('span');title.textContent=node.name||'승인 노드';marker.bindTooltip(title);marker.on('click',()=>window.selectNode(id,title.textContent));state.markerLayer.addLayer(marker);
    }
}
function finishSelection(target,name){
    state.isMapSelectMode=false;state.markerLayer.clearLayers();
    if(target==='start'){startDisplay.innerText=name;state.selectionTarget='end';}else{endDisplay.innerText=name;state.selectionTarget=null;}
    searchInput.value=name;suggestionList.classList.add('hidden');setSheet(true);statusBadge.innerText=target==='start'?'출발지 선택 완료':'도착지 선택 완료';
    if(state.start.id&&state.end.id)showSelectionCard();
}
window.selectNode=function(id,name){
    const target=state.selectionTarget;if(!target||state.snapshot?.referenceOnly||!state.nodeMap.has(id))return;
    state[target]={id,name,type:id.startsWith('in_')?'indoor':'outdoor'};
    const request=materializeOutdoorRequest(state.snapshot,state);if(request.invalid.includes(target)){statusBadge.innerText='승인 경로 연결이 변경되었습니다';return;}
    state.graph=request.graph;for(const key of ['start','end'])state[key].id=request.ids[key];finishSelection(target,name);
};

function showSelectionCard() {
    searchSection.classList.add('hidden');
    selectionCard.classList.remove('hidden');
}

function resetSelection() {
    state.start = { type: null, id: null, name: '' };
    state.end = { type: null, id: null, name: '' };
    state.selectionTarget = 'start';
    
    startDisplay.innerText = '미선택';
    endDisplay.innerText = '미선택';
    
    selectionCard.classList.add('hidden');
    searchSection.classList.remove('hidden');
    searchInput.value = '';
    
    clearPath(map,state.lines);state.lines=[];state.markerLayer.clearLayers();state.isMapSelectMode=false;
    if(state.snapshot)state.graph=materializeOutdoorRequest(state.snapshot,state).graph;
    setSheet(!state.snapshot?.referenceOnly);
}

/**
 * [5. 경로 탐색 실행]
 */
async function runRoute() {
    if(state.snapshot?.referenceOnly){statusBadge.innerText='DB 미연결 · 참고 지도';return;}
    if (!state.start.id || !state.end.id) return;

    statusBadge.innerText = '경로 계산 중...';
    clearPath(map,state.lines);state.lines=[];
    
    // 기존 pathfinder.js 활용
    // 실제 구현 시 state.graph와 비용 모드(radio button)를 전달
    const mode = document.querySelector('input[name="cost-mode"]:checked').value;
    
    try {
        // pathfinder.js의 findPath 호출 (기존 로직 재사용)
        const result = findRoute(state.graph,state.start.id,state.end.id,mode);
        
        if (result.found && result.path.length > 0) {
            // 결과 그리기 (기존 renderer.js 활용)
            clearPath(map,state.lines);state.lines=drawPath(map,result,state.graph);
            statusBadge.innerText = advisoryView?'OSM 예상 경로 탐색 완료':'경로 탐색 완료';
        } else {
            statusBadge.innerText = '경로를 찾을 수 없음';
        }
    } catch (e) {
        console.error(e);
        statusBadge.innerText = '경로 계산 오류';
    }
}

// 실행
init();
