import { loadCampusSnapshot, subscribeCampusSnapshot, floorDisplayLabel } from '../js/campus/local-data.js';
import { initMap } from '../js/campus/map_core.js';
import { loadGraph } from '../js/campus/graph_manager.js';
import { drawPath, clearPath } from '../js/campus/renderer.js';
// 기존 pathfinder 로직을 가져오기 위해 별도 모듈화 되어있다고 가정하거나 내부 구현
import { findRoute } from '../js/campus/pathfinder.js';

/**
 * [모바일 전용 상태 관리]
 */
const map = initMap('map');
const state = {
    graph: null,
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

/**
 * [1. 초기화]
 */
async function init() {
    try {
        statusBadge.innerText = '데이터 로딩 중...';
        
        // 기존 map_outdoor.js의 init 로직을 모바일용으로 최적화하여 병렬 로드
        const snapshot=await loadCampusSnapshot();
        state.graph=await loadGraph(snapshot);
        state.indoorNodes=snapshot.tables.indoor_nodes;
        state.buildings=snapshot.tables.buildings;
        state.floors=snapshot.tables.floors;
        state.outdoorNodes=snapshot.tables.outdoor_nodes;

        // 검색 엔진을 위한 통합 노드 맵 구축
        buildUnifiedNodeMap();
        
        statusBadge.innerText = '준비 완료';
        bindEvents();
        subscribeCampusSnapshot(async snapshot=>{state.graph=await loadGraph(snapshot);state.indoorNodes=snapshot.tables.indoor_nodes;state.buildings=snapshot.tables.buildings;state.floors=snapshot.tables.floors;state.outdoorNodes=snapshot.tables.outdoor_nodes;buildUnifiedNodeMap();if(state.start.id&&state.end.id)runRoute();});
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
        state.isMapSelectMode = true;
        state.selectionTarget = state.start.id ? 'end' : 'start';
        statusBadge.innerText = '지도에서 지점을 터치하세요';
        alert('지도의 마커를 터치하여 위치를 선택하세요.');
    });

    // 지도 클릭 이벤트 (지도에서 직접 선택 기능)
    map.on('click', (e) => {
        if (!state.isMapSelectMode) return;

        // 클릭한 좌표에서 가장 가까운 노드 찾기 (실제 구현 시 거리 계산 로직 필요)
        const clickedNode = findNearestNode(e.latlng);
        if (clickedNode) {
            selectNode(clickedNode.id, clickedNode.displayName);
        }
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
window.selectNode = function(id, name) {
    const target = state.selectionTarget;
    state[target] = { id, name, type: id.startsWith('in_') ? 'indoor' : 'outdoor' };
    
    // UI 업데이트
    if (target === 'start') {
        startDisplay.innerText = name;
        state.selectionTarget = 'end';
    } else {
        endDisplay.innerText = name;
        state.selectionTarget = null;
    }

    // 검색창 및 리스트 닫기
    searchInput.value = name;
    suggestionList.classList.add('hidden');
    
    // UI 모드 전환 (검색창 -> 결과 카드)
    if (state.start.id && state.end.id) {
        showSelectionCard();
    }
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
    
    clearPath(map,state.lines);state.lines=[];
}

/**
 * [5. 경로 탐색 실행]
 */
async function runRoute() {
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
            statusBadge.innerText = '경로 탐색 완료';
        } else {
            statusBadge.innerText = '경로를 찾을 수 없음';
        }
    } catch (e) {
        console.error(e);
        statusBadge.innerText = '경로 계산 오류';
    }
}

// 헬퍼 함수: 가장 가까운 노드 찾기
function findNearestNode(latlng) {
    let nearest = null;
    let minDist = Infinity;

    for (const [id, node] of state.nodeMap.entries()) {
        // 실내/외 좌표 체계가 다르므로 주의 필요 (실외는 lat/lng, 실내는 x/y)
        if(node.type!=='outdoor'||!Number.isFinite(Number(node.lat))||!Number.isFinite(Number(node.lng)))continue;
        const nodeLat=Number(node.lat);const nodeLng=Number(node.lng);
        
        const dist = map.distance(latlng, [nodeLat, nodeLng]);
        if (dist < minDist) {
            minDist = dist;
            nearest = node;
        }
    }
    return minDist<=100?nearest:null;
}

// 실행
init();
