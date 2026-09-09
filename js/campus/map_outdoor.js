/**
 * map_outdoor.js v3.0.7
 * 실외 지도 관련 기능을 담당하는 모듈
 * 
 * 1. 지도 초기화 및 기본 설정
 * 2. 실외 노드 및 경로 렌더링
 * 3. 출발지/도착지 선택 UI 처리
 * 4. 경로 탐색 및 결과 표시
 * 5. 실시간 혼잡도 데이터 반영
 * 
 */

import { supabase } from '../admin/common/adminApi.js';
import { initMap } from '../campus/map_core.js';
import { loadGraph } from '../campus/graph_manager.js';
import { drawPath, clearPath } from '../campus/renderer.js';

// 1. 초기화 및 상태 관리
const map = initMap('map');

const state = {
  graph: null,
  start: { type: null, id: null },
  end: { type: null, id: null },
  routes: [],
  activeRoute: 0,
  markerByNodeId: new Map(),
  outdoorPathSet: null,
  lines: [],
  indoorNodes: [],
  buildings: [],
  nodeStatus: new Map() // 실시간 혼잡도 저장을 위한 Map
};

const COST_ORDER = ['optimal', 'fastest', 'stairs_avoid'];
let routeWorker = null;
let routeRequestId = 0;
let graphReloadTimer = null;

// DOM 요소 참조
const startToggle = document.getElementById('startToggle');
const endToggle = document.getElementById('endToggle');
const startBuildingSel = document.getElementById('startBuilding');
const endBuildingSel = document.getElementById('endBuilding');
const startIndoorSel = document.getElementById('startIndoorNode');
const endIndoorSel = document.getElementById('endIndoorNode');
const startIndoorBox = document.getElementById('startIndoorBox');
const endIndoorBox = document.getElementById('endIndoorBox');
const runBtn = document.getElementById('runRoute');
const resetBtn = document.getElementById('reset');
const indoorBtn = document.getElementById('viewIndoor');
const stepsBody = document.getElementById('stepsBody');
const statusEl = document.getElementById('status');
const mobilePanelHandle = document.getElementById('mobilePanelHandle');
const searchPanel = document.getElementById('panel');
const stepsPanel = document.getElementById('steps');
const stepsHeader = document.getElementById('stepsHeader');

function setStatus(t) {
  if (statusEl) statusEl.innerText = t;
}

function setMobileSearchExpanded(expanded) {
  if (!searchPanel || !window.matchMedia('(max-width: 900px)').matches) return;
  searchPanel.classList.toggle('mobile-collapsed', !expanded);
  mobilePanelHandle?.setAttribute('aria-expanded', String(expanded));
  mobilePanelHandle?.setAttribute('aria-label', expanded ? '검색 패널 접기' : '검색 패널 펼치기');
  setTimeout(() => map.invalidateSize(), 320);
}

// 2. 앱 시작 및 초기화
init();

async function init() {
  try {
    const [graph, buildingRes, statusRes] = await Promise.all([
      loadGraph(),
      supabase.from('buildings').select('id,name'),
      supabase.from('node_status').select('node_id,node_scope,last_congestion_level')
    ]);

    state.graph = graph;
    state.indoorNodes = [...graph.nodeMap.values()]
      .filter(node => node.type === 'indoor')
      .map(node => ({
        id: node.raw_id,
        name: node.name,
        building_id: node.building_id,
        floor_id: node.floor_id
      }));
    state.buildings = buildingRes.data || [];
    initializeRouteWorker(graph);
    
    // 초기 혼잡도 데이터 로드
    if (statusRes.data) {
      statusRes.data.forEach(s => {
        const key = `${s.node_scope}_${s.node_id}`;
        state.nodeStatus.set(key, s.last_congestion_level);
      });
    }

    bindUI();
    fillBuildingSelect();
    subscribeRealtime();

    setStatus('출발/도착 유형을 선택하세요');
  } catch (e) {
    console.error('Initialization Error:', e);
    setStatus('초기화 실패');
  }
}

function initializeRouteWorker(graph) {
  if (!routeWorker) {
    routeWorker = new Worker('/js/campus/pathWorker.js', { type: 'module' });
  }
  routeWorker.postMessage({ type: 'init', graphObj: graph });
}

// 3. UI 이벤트 바인딩
function bindUI() {
  if (indoorBtn) indoorBtn.onclick = openIndoorRoute;

  if (mobilePanelHandle && searchPanel) {
    setMobileSearchExpanded(false);
    mobilePanelHandle.onclick = () => {
      setMobileSearchExpanded(searchPanel.classList.contains('mobile-collapsed'));
    };

    let panelTouchStartY = null;
    searchPanel.addEventListener('touchstart', event => {
      panelTouchStartY = event.touches[0]?.clientY ?? null;
    }, { passive: true });
    searchPanel.addEventListener('touchend', event => {
      if (panelTouchStartY == null) return;
      const endY = event.changedTouches[0]?.clientY ?? panelTouchStartY;
      const delta = endY - panelTouchStartY;
      panelTouchStartY = null;
      if (Math.abs(delta) < 45) return;
      setMobileSearchExpanded(delta < 0);
    }, { passive: true });
  }

  if (stepsHeader && stepsPanel) {
    stepsHeader.onclick = () => {
      const collapsed = stepsPanel.classList.toggle('steps-collapsed');
      stepsHeader.setAttribute('aria-expanded', String(!collapsed));
    };
  }

  startToggle.querySelectorAll('.toggle').forEach(el => {
    el.onclick = () => {
      startToggle.querySelectorAll('.toggle').forEach(x => x.classList.remove('active'));
      el.classList.add('active');
      state.start.type = el.dataset.type;
      state.start.id = null;
      toggleIndoorUI();
      renderOutdoor();
    };
  });

  endToggle.querySelectorAll('.toggle').forEach(el => {
    el.onclick = () => {
      endToggle.querySelectorAll('.toggle').forEach(x => x.classList.remove('active'));
      el.classList.add('active');
      state.end.type = el.dataset.type;
      state.end.id = null;
      toggleIndoorUI();
      renderOutdoor();
    };
  });

  startBuildingSel.onchange = e => fillIndoorNodes(e.target.value, startIndoorSel);
  endBuildingSel.onchange = e => fillIndoorNodes(e.target.value, endIndoorSel);

  startIndoorSel.onchange = e => { state.start.id = e.target.value || null; };
  endIndoorSel.onchange = e => { state.end.id = e.target.value || null; };

  runBtn.onclick = runRoute;
  resetBtn.onclick = resetAll;
}

/**
 * [개선 버전] 혼잡도 알림이 포함된 경로 가이드 생성 함수
 */
function generateGuideText(path, nodeMap, nodeDegreeMap) {
  if (!path || path.length === 0) return '경로 정보가 없습니다.';

  const meaningfulNodes = path.map((id, index) => {
    let targetId = id;
    const strId = String(id);

    if (strId.startsWith('in_')) {
      targetId = strId.replace('in_', '');
    }

    const node = nodeMap.get(Number(targetId)) || nodeMap.get(targetId) || nodeMap.get(strId);
    if (!node) return null;

    const isStart = (index === 0);
    const isEnd = (index === path.length - 1);
    
    if (isStart) return { text: '출발지', isCongested: false };
    if (isEnd) return { text: '도착지', isCongested: false };

    // 1. 환승 지점(Transfer) 판별
    let isTransferNode = false;
    if (index < path.length - 1) {
      const nextId = path[index + 1];
      const nextEdge = state.graph.edgeMap.get(strId + '-' + String(nextId)) || 
                       state.graph.edgeMap.get(String(nextId) + '-' + strId);
      if (nextEdge && nextEdge.type === 'transfer') isTransferNode = true;
    }

    // 2. 혼잡도 판별 (실시간 데이터 반영)
    // node_status 테이블의 scope(indoor/outdoor)를 노드 타입에서 유추
    const scope = node.type === 'outdoor' ? 'outdoor' : 'indoor';
    const congestion = state.nodeStatus.get(`${scope}_${targetId}`);
    const isCongested = congestion === 'HIGH';

    // 3. 거점(Degree >= 10) 판별
    const degree = (nodeDegreeMap && nodeDegreeMap.get(strId)) || 0;
    const isHub = degree >= 10;
    const name = node.name ? node.name.trim() : null;

    if ((isTransferNode || isHub) && name) {
      return { 
        text: name, 
        isCongested: isCongested 
      };
    }

    return null; 
  }).filter(n => n !== null);

  if (meaningfulNodes.length === 0) return '📍 경로를 계산 중입니다...';
  
  const uniqueNodes = meaningfulNodes.filter((n, idx) => 
    idx === 0 || n.text !== meaningfulNodes[idx - 1].text
  );

  let result = `<span class="guide-node">${uniqueNodes[0].text}${uniqueNodes[0].isCongested ? ' <small>⚠️ 혼잡</small>' : ''}</span>`;
  for (let i = 1; i < uniqueNodes.length; i++) {
    const node = uniqueNodes[i];
    const congestionTag = node.isCongested ? ' <small>⚠️ 혼잡</small>' : '';
    result += ` <span class="guide-arrow">→</span> <span class="guide-node">${node.text}${congestionTag}</span>`;
  }

  return result;
}

/**
 * 경로 카드 렌더링 (혼잡 정보 포함)
 */
function renderRoutes() {
  if (!stepsBody) return;
  stepsBody.innerHTML = '';
  if (stepsPanel && state.routes.length && !window.matchMedia('(max-width: 900px)').matches) {
    stepsPanel.classList.remove('steps-collapsed');
    stepsHeader?.setAttribute('aria-expanded', 'true');
  }
  
  state.routes.forEach((r, i) => {
    const card = document.createElement('div');
    card.className = `route-card ${r.disabled ? 'disabled' : ''} ${i === state.activeRoute ? 'active' : ''}`;
    
    const header = document.createElement('div');
    header.innerHTML = r.disabled
      ? '<span style="color:#94a3b8;">❌ 이용 불가</span>'
      : `<b>${label(r.type)}</b> <span style="float:right; font-size:12px;">⏱ ${r.time}분</span>`;
    card.appendChild(header);

    if (i === state.activeRoute && !r.disabled) {
      const guide = document.createElement('div');
      guide.className = 'guide-text';
      const degreeMap = (state.graph && state.graph.nodeDegreeMap) ? state.graph.nodeDegreeMap : new Map();
      guide.innerHTML = generateGuideText(r.path, state.graph.nodeMap, degreeMap);
      card.appendChild(guide);
    }
    
    if (!r.disabled) {
      card.onclick = () => setActive(i);
    }
    stepsBody.appendChild(card);
  });
}

async function runRoute() {
  if (!state.start.type || !state.end.type || !state.start.id || !state.end.id) {
    setStatus('출발지와 도착지를 모두 설정해주세요.');
    return;
  }

  setMobileSearchExpanded(false);
  setStatus('경로 계산 중...');
  clearPath(map, state.lines);
  state.lines = [];
  state.routes = [];

  if (!routeWorker) initializeRouteWorker(state.graph);
  const requestId = ++routeRequestId;
  runBtn.disabled = true;

  routeWorker.onmessage = (e) => {
    if (e.data.type !== 'route-batch-result' || e.data.requestId !== requestId) return;
    runBtn.disabled = false;
    if (e.data.error) {
      setStatus('경로 계산 실패');
      return;
    }

    const routeMap = new Map((e.data.results || []).map(result => [result.mode, result]));
    state.routes = COST_ORDER.map(type => {
      const result = routeMap.get(type);
      return result?.found && result.path?.length
        ? { type, path: result.path, time: calcTime(result.path), disabled: false }
        : { type, disabled: true };
    });
    state.activeRoute = 0;

    if (!state.routes[0].disabled) {
      setActive(0);
      const indoorSegs = splitPathByType(state.routes[0].path, state.graph.nodeMap)
        .filter(segment => segment.type === 'indoor');
      if (indoorSegs.length) localStorage.setItem('indoorRoute', JSON.stringify(indoorSegs));
      if (indoorBtn) indoorBtn.disabled = false;
    }

    renderRoutes();
    setStatus('경로 탐색 완료');
  };

  routeWorker.postMessage({
    type: 'route-batch',
    requestId,
    start: state.start.id,
    end: state.end.id,
    modes: COST_ORDER
  });
}

function setActive(i) {
  state.activeRoute = i;
  clearPath(map, state.lines);
  state.lines = [];

  const r = state.routes[i];
  if (r && !r.disabled) {
    const pathSet = new Set(r.path);
    renderOutdoor(pathSet);

    const outdoorSegs = splitPathByType(r.path, state.graph.nodeMap).filter(s => s.type === 'outdoor');
    for (const seg of outdoorSegs) {
      state.lines.push(...drawPath(map, seg.nodes, state.graph));
    }
    setStatus(`${label(r.type)} (${r.time}분)`);
  }
  renderRoutes();
}

// 5. 유틸리티 함수 (기존 로직 유지)

function label(type) {
  const labels = {
    'optimal': '최적 경로',
    'fastest': '최단 시간',
    'stairs_avoid': '계단 제외'
  };
  return labels[type] || type;
}

function calcTime(path) {
  if (!state.graph) return 0;
  let totalSec = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const e = state.graph.edgeMap.get(path[i] + '-' + path[i + 1]) || 
              state.graph.edgeMap.get(path[i + 1] + '-' + path[i]);
    if (!e) continue;
    const d = e.distance || 1;
    totalSec += d / 1.4;
  }
  return Math.ceil(totalSec / 60);
}

function splitPathByType(path, nodeMap) {
  const segs = [];
  if (!path || path.length < 2) return segs;
  let current = [];
  let currentType = null;

  for (let i = 0; i < path.length - 1; i++) {
    const a = nodeMap.get(path[i]);
    const b = nodeMap.get(path[i + 1]);
    if (!a || !b) continue;

    const isOutdoor = a.type === 'outdoor' && b.type === 'outdoor';
    const segType = isOutdoor ? 'outdoor' : 'indoor';

    if (currentType !== segType) {
      if (current.length >= 2) segs.push({ type: currentType, nodes: current });
      currentType = segType;
      current = [path[i], path[i + 1]];
    } else {
      current.push(path[i + 1]);
    }
  }
  if (current.length >= 2) segs.push({ type: currentType, nodes: current });
  return segs;
}

function renderOutdoor(pathSet = null) {
  if (!state.graph) return;
  state.outdoorPathSet = pathSet;
  state.graph.nodeMap.forEach(n => {
    if (n.type !== 'outdoor') return;
    const isStart = state.start.id === n.id;
    const isEnd = state.end.id === n.id;
    const shouldShow = !pathSet || pathSet.has(n.id) || isStart || isEnd;
    let marker = state.markerByNodeId.get(n.id);

    if (!marker) {
      marker = L.circleMarker([n.lat, n.lng]);
      marker.on('click', () => {
        if (state.start.type === 'outdoor' && !state.start.id) {
          state.start.id = n.id;
          setStatus('출발지 선택 완료');
        } else if (state.end.type === 'outdoor' && !state.end.id) {
          state.end.id = n.id;
          setStatus('도착지 선택 완료');
        }
        renderOutdoor(state.outdoorPathSet);
      });
      state.markerByNodeId.set(n.id, marker);
    }

    marker.setRadius(isStart || isEnd ? 9 : 6);
    marker.setStyle({
      color: isStart ? '#10b981' : isEnd ? '#f59e0b' : '#2563eb',
      weight: isStart || isEnd ? 3 : 2
    });
    if (shouldShow && !map.hasLayer(marker)) marker.addTo(map);
    if (!shouldShow && map.hasLayer(marker)) map.removeLayer(marker);
  });
}

function clearMarkers() {
  state.markerByNodeId.forEach(marker => {
    if (map.hasLayer(marker)) map.removeLayer(marker);
  });
  state.outdoorPathSet = null;
}

function invalidateMarkers() {
  clearMarkers();
  state.markerByNodeId.clear();
}

function fillBuildingSelect() {
  [startBuildingSel, endBuildingSel].forEach(sel => {
    sel.innerHTML = '<option value="">건물 선택</option>';
    state.buildings.forEach(b => {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = b.name;
      sel.appendChild(opt);
    });
  });
}

function fillIndoorNodes(buildingId, targetSel) {
  targetSel.innerHTML = '<option value="">노드 선택</option>';
  state.indoorNodes
    .filter(n => String(n.building_id) === String(buildingId) && n.name?.trim())
    .forEach(n => {
      const opt = document.createElement('option');
      opt.value = 'in_' + n.id;
      opt.textContent = n.name;
      targetSel.appendChild(opt);
    });
}

function openIndoorRoute() {
  if (localStorage.getItem('indoorRoute')) {
    location.href = '/html/campus/map_indoor.html';
  } else {
    setStatus('실내 경로 데이터가 없습니다.');
  }
}

function toggleIndoorUI() {
  startIndoorBox.style.display = state.start.type === 'indoor' ? 'block' : 'none';
  endIndoorBox.style.display = state.end.type === 'indoor' ? 'block' : 'none';
}

function resetAll() {
  state.start = { type: null, id: null };
  state.end = { type: null, id: null };
  state.routes = [];
  state.activeRoute = 0;
  clearPath(map, state.lines);
  state.lines = [];
  clearMarkers();
  if (stepsBody) stepsBody.innerHTML = '<div class="guide-empty">경로를 검색하면 추천 경로가 표시됩니다.</div>';
  if (stepsPanel) stepsPanel.classList.add('steps-collapsed');
  stepsHeader?.setAttribute('aria-expanded', 'false');
  startToggle.querySelectorAll('.toggle').forEach(x => x.classList.remove('active'));
  endToggle.querySelectorAll('.toggle').forEach(x => x.classList.remove('active'));
  if (indoorBtn) indoorBtn.disabled = true;
  toggleIndoorUI();
  setStatus('초기화 완료');
}

/**
 * 실시간 데이터 구독 (Edges & Node Status)
 */
function subscribeRealtime() {
  // 1. 엣지 변경 시 그래프 재로드
  supabase.channel('edges-update')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'outdoor_edges' }, async () => {
      clearTimeout(graphReloadTimer);
      graphReloadTimer = setTimeout(async () => {
        state.graph = await loadGraph();
        initializeRouteWorker(state.graph);
        invalidateMarkers();
        if (state.start.type === 'outdoor' || state.end.type === 'outdoor') renderOutdoor();
        if (state.start.id && state.end.id) runRoute();
      }, 300);
    })
    .subscribe();

  // 2. 노드 혼잡도(Status) 변경 시 실시간 반영
  supabase.channel('status-update')
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'node_status' }, (payload) => {
      const { node_id, node_scope, last_congestion_level } = payload.new;
      const key = `${node_scope}_${node_id}`;
      state.nodeStatus.set(key, last_congestion_level);
      
      // 현재 경로가 활성화되어 있다면 가이드 텍스트 갱신
      if (state.routes.length > 0 && state.routes[state.activeRoute] && !state.routes[state.activeRoute].disabled) {
        renderRoutes(); 
      }
    })
    .subscribe();
}

document.addEventListener('keydown', e => { if (e.key === 'Escape') resetAll(); });
