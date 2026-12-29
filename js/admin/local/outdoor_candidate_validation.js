import {loadReferenceContextData} from '../../campus/runtime-mode.js';
import { makeApprovalIndex, hasOtherApprovedEdge } from './candidate-view-index.js';
const VALIDATION_PATH_IDS = new Set(['CAMPUS-MAIN', 'ENGINEERING-ACCESS', 'LIBRARY-CONNECTOR']);
const CAMPUS_CENTER = [126.9980, 37.5585];
const LOCAL_API_ORIGIN = '';

const elements = {
  input: document.getElementById('path-input'),
  map: document.getElementById('candidate-map'),
  mapStage: document.getElementById('map-stage'),
  mapEmpty: document.getElementById('map-empty'),
  tiles: document.getElementById('tile-layer'),
  body: document.getElementById('candidate-body'),
  empty: document.getElementById('candidate-empty'),
  refresh: document.getElementById('refresh-btn'),
  generateNode: document.getElementById('generate-node-btn'),
  generateEdge: document.getElementById('generate-edge-btn'),
  connectAdjacent: document.getElementById('connect-adjacent-btn'),
  createEdge: document.getElementById('create-edge-btn'),
  cancelEdge: document.getElementById('cancel-edge-btn'),
  edgeBuilder: document.getElementById('edge-builder'),
  edgeSelectionCount: document.getElementById('edge-selection-count'),
  edgeFromNode: document.getElementById('edge-from-node'),
  edgeToNode: document.getElementById('edge-to-node'),
  edgeGeometryMode: document.getElementById('edge-geometry-mode'),
  loadOsm: document.getElementById('load-osm-btn'),
  toast: document.getElementById('toast'),
  connection: document.getElementById('connection-chip'),
  jobs: document.getElementById('job-list'),
  reviewDrawer: document.getElementById('review-drawer'),
  sourceDialog: document.getElementById('source-dialog'),
  cursorCoordinate: document.getElementById('cursor-coordinate'),
  zoomLevel: document.getElementById('zoom-level'),
  hiddenSampleCount: document.getElementById('hidden-sample-count'),
  edgeActionHint: document.getElementById('edge-action-hint'),
  reviewSearch: document.getElementById('review-search'),
  reviewStatusFilter: document.getElementById('review-status-filter'),
  reviewResultCount: document.getElementById('review-result-count'),
  reviewClearFilters: document.getElementById('review-clear-filters'),
  loadMoreCandidates: document.getElementById('load-more-candidates'),
  bulkSelection: document.getElementById('bulk-selection'),
  bulkSelectionCount: document.getElementById('bulk-selection-count'),
  bulkSelectionDetail: document.getElementById('bulk-selection-detail'),
  bulkApprove: document.getElementById('bulk-approve-btn'),
  bulkClear: document.getElementById('bulk-clear-btn'),
  generationProgress: document.getElementById('generation-progress'),
  generationStage: document.getElementById('generation-stage'),
  generationPercent: document.getElementById('generation-percent'),
  generationProgressBar: document.getElementById('generation-progress-bar'),
  generationMessage: document.getElementById('generation-message'),
  generationElapsed: document.getElementById('generation-elapsed'),
  generationRemaining: document.getElementById('generation-remaining'),
  layers: {
    source: document.getElementById('layer-source'),
    pending: document.getElementById('layer-pending'),
    approved: document.getElementById('layer-approved'),
    rejected: document.getElementById('layer-rejected'),
    reference:document.getElementById('layer-reference'),
    tiles:document.getElementById('layer-tiles')
  }
};

let dashboard = null;
let referenceContext=null;
let activeFilter = 'ALL';
let activeStatusFilter = 'CANDIDATE';
let candidateSearch = '';
let candidateDisplayLimit = 40;
const candidatePageSize = 40;
const minZoom = 13;
const maxZoom = 22;
const maxTileZoom = 19;
let selectedCandidateId = null;
const areaSelectedIds = new Set();
const edgeNodeIds = [];
const manualEdgeWaypoints = [];
let edgeSelectionActive = false;
let edgeCreationRunning = false;
let toastTimer = null;
let renderFrame = null;
let dragFrame = null;
let currentCenter = null;
let currentZoom = null;
let dragState = null;
let selectionDrag = null;
let wheelAccumulator = 0;
elements.input.value = '[]';

function showToast(message, error = false) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.className = `toast show${error ? ' error' : ''}`;
  toastTimer = setTimeout(() => { elements.toast.className = 'toast'; }, 3400);
}

async function requestJson(url, options = {}) {
  const response = await fetch(`${LOCAL_API_ORIGIN}${url}`, options);
  if (response.status === 401) { window.location.href = '/html/admin/admin_login.html'; throw new Error('로컬 관리자 로그인 필요'); }
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || '요청을 완료하지 못했습니다.');
    error.code = payload.code;
    throw error;
  }
  return payload;
}

function setText(id, value) {
  document.getElementById(id).textContent = String(value ?? 0);
}

function candidateGeometry(candidate) {
  return candidate.final_geometry || candidate.original_geometry;
}

function candidatePathIds(candidate) {
  const payload = candidate.final_payload || candidate.original_payload || {};
  const ids = new Set();
  if (payload.pathId) ids.add(String(payload.pathId));
  for (const ref of payload.pathRefs || []) if (ref.pathId) ids.add(String(ref.pathId));
  for (const path of payload.sourcePaths || []) if (path.id) ids.add(String(path.id));
  return [...ids];
}

function isValidationCandidate(candidate) {
  return candidatePathIds(candidate).some((id) => id.startsWith('SMOKE-') || VALIDATION_PATH_IDS.has(id));
}

let cachedDashboard, cachedOperational=[], cachedById=new Map();
const approvalIndices=new WeakMap();
function operationalCandidates() {
  if(cachedDashboard!==dashboard){cachedDashboard=dashboard;cachedOperational=(dashboard?.candidates||[]).filter(candidate=>!isValidationCandidate(candidate));cachedById=new Map(cachedOperational.map(c=>[c.id,c]));}
  return cachedOperational;
}
function candidateById(id){operationalCandidates();return cachedById.get(id);}

let cachedInputText=null,cachedPaths=[];
function inputPaths(){const input=elements.input.value;if(input!==cachedInputText){cachedInputText=input;try{const parsed=JSON.parse(input);cachedPaths=Array.isArray(parsed)?parsed:[];}catch{cachedPaths=[];}}return cachedPaths;}

function worldPixel([lng, lat], zoom) {
  const scale = 256 * (2 ** zoom);
  const boundedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const sinLatitude = Math.sin(boundedLat * Math.PI / 180);
  return [
    (lng + 180) / 360 * scale,
    (0.5 - Math.log((1 + sinLatitude) / (1 - sinLatitude)) / (4 * Math.PI)) * scale
  ];
}

function coordinateFromWorld([x, y], zoom) {
  const scale = 256 * (2 ** zoom);
  const longitude = x / scale * 360 - 180;
  const mercator = Math.PI - 2 * Math.PI * y / scale;
  return [longitude, 180 / Math.PI * Math.atan(Math.sinh(mercator))];
}

function mapCoordinates() {
  const coordinates = inputPaths().flatMap((path) => path.coordinates || []);
  for (const candidate of operationalCandidates()) {
    const geometry = candidateGeometry(candidate);
    if (geometry?.type === 'Point') coordinates.push(geometry.coordinates);
    if (geometry?.type === 'LineString') coordinates.push(...geometry.coordinates);
  }
  return coordinates;
}

function currentMapBbox() {
  const width = (elements.mapStage.clientWidth||640);
  const height = (elements.mapStage.clientHeight||420);
  const centerWorld = worldPixel(currentCenter || CAMPUS_CENTER, currentZoom ?? 17);
  const northwest = coordinateFromWorld([centerWorld[0] - width / 2, centerWorld[1] - height / 2], currentZoom ?? 17);
  const southeast = coordinateFromWorld([centerWorld[0] + width / 2, centerWorld[1] + height / 2], currentZoom ?? 17);
  const center = currentCenter || CAMPUS_CENTER;
  const halfLat = Math.min((northwest[1] - southeast[1]) / 2, 0.01);
  const halfLng = Math.min((southeast[0] - northwest[0]) / 2, 0.01);
  return [center[1] - halfLat, center[0] - halfLng, center[1] + halfLat, center[0] + halfLng];
}

function fittedView(coordinates, width, height) {
  const lngs = coordinates.map((point) => point[0]);
  const lats = coordinates.map((point) => point[1]);
  const center = [(Math.min(...lngs) + Math.max(...lngs)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
  for (let zoom = maxZoom; zoom >= minZoom; zoom -= 1) {
    const pixels = coordinates.map((coordinate) => worldPixel(coordinate, zoom));
    const spanX = Math.max(...pixels.map((point) => point[0])) - Math.min(...pixels.map((point) => point[0]));
    const spanY = Math.max(...pixels.map((point) => point[1])) - Math.min(...pixels.map((point) => point[1]));
    if (spanX <= width - 180 && spanY <= height - 140) return { center, zoom };
  }
  return { center, zoom: minZoom };
}

function renderTiles(centerWorld, zoom, width, height) {
  elements.tiles.replaceChildren();
  if(!elements.layers.tiles.checked)return; // external imagery is opt-in
  const tileZoom = Math.min(zoom, maxTileZoom);
  const overzoomScale = 2 ** (zoom - tileZoom);
  const displayTileSize = 256 * overzoomScale;
  const topLeft = [centerWorld[0] - width / 2, centerWorld[1] - height / 2];
  const minTileX = Math.floor(topLeft[0] / displayTileSize) - 1;
  const maxTileX = Math.floor((topLeft[0] + width) / displayTileSize) + 1;
  const minTileY = Math.floor(topLeft[1] / displayTileSize) - 1;
  const maxTileY = Math.floor((topLeft[1] + height) / displayTileSize) + 1;
  const tileCount = 2 ** tileZoom;
  for (let tileY = minTileY; tileY <= maxTileY; tileY += 1) {
    if (tileY < 0 || tileY >= tileCount) continue;
    for (let tileX = minTileX; tileX <= maxTileX; tileX += 1) {
      const image = document.createElement('img');
      const wrappedX = ((tileX % tileCount) + tileCount) % tileCount;
      image.src = `https://tile.openstreetmap.org/${tileZoom}/${wrappedX}/${tileY}.png`;
      image.alt = '';
      image.draggable = false;
      image.referrerPolicy = 'no-referrer';
      image.style.left = `${tileX * displayTileSize - topLeft[0]}px`;
      image.style.top = `${tileY * displayTileSize - topLeft[1]}px`;
      image.style.width = `${displayTileSize}px`;
      image.style.height = `${displayTileSize}px`;
      elements.tiles.append(image);
    }
  }
}

function scheduleMapRender() {
  cancelAnimationFrame(renderFrame);
  renderFrame = requestAnimationFrame(renderMap);
}

function scheduleDragPreview() {
  cancelAnimationFrame(dragFrame);
  dragFrame = requestAnimationFrame(() => {
    if (!dragState) return;
    const transform = `translate3d(${dragState.offsetX}px, ${dragState.offsetY}px, 0)`;
    elements.tiles.style.transform = transform;
    elements.map.style.transform = transform;
  });
}

function clearDragPreview() {
  cancelAnimationFrame(dragFrame);
  dragFrame = null;
  elements.tiles.style.transform = '';
  elements.map.style.transform = '';
}

function isLayerVisible(candidate) {
  if (candidate.status === 'CANDIDATE') return elements.layers.pending.checked;
  if (candidate.status === 'REJECTED') return elements.layers.rejected.checked;
  return elements.layers.approved.checked;
}

function selectCandidate(candidateId, focusFromMap = false) {
  selectedCandidateId = candidateId;
  if (focusFromMap) {
    const candidate = candidateById(candidateId);
    activeFilter = 'ALL';
    activeStatusFilter = 'ALL';
    candidateSearch = candidateId.slice(0, 8);
    candidateDisplayLimit = candidatePageSize;
    elements.reviewSearch.value = candidateSearch;
    elements.reviewStatusFilter.value = activeStatusFilter;
    document.querySelectorAll('[data-filter]').forEach((item) => item.classList.toggle('active', item.dataset.filter === 'ALL'));
  }
  elements.reviewDrawer.classList.add('open');
  renderMap();
  renderCandidates();
  requestAnimationFrame(() => document.getElementById(`candidate-${candidateId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
}

function edgeNodeLabel(candidate, prefix) {
  if (!candidate) return `${prefix} · 선택 전`;
  const coordinate = candidateGeometry(candidate)?.coordinates || [];
  return `${prefix} · ${candidate.id.slice(0, 8)} · ${Number(coordinate[1]).toFixed(6)}, ${Number(coordinate[0]).toFixed(6)}`;
}

function updateEdgeBuilder() {
  const candidates = operationalCandidates();
  const selected = edgeNodeIds.map((id) => candidateById(id)).filter(Boolean);
  elements.edgeBuilder.hidden = !edgeSelectionActive;
  elements.edgeBuilder.classList.toggle('chain-active', edgeSelectionActive && selected.length === 1);
  elements.edgeSelectionCount.textContent = `${selected.length} / 2 · 연속 모드 · 경유 ${manualEdgeWaypoints.length}`;
  elements.edgeFromNode.textContent = edgeNodeLabel(selected[0], 'FROM');
  elements.edgeToNode.textContent = edgeNodeLabel(selected[1], 'TO');
  elements.createEdge.disabled = selected.length !== 2 || edgeCreationRunning;
  elements.generateEdge.textContent = edgeSelectionActive ? '연결 중 · Esc로 종료' : '수동 연속 연결';
}

function stopEdgeSelection() {
  edgeSelectionActive = false;
  edgeNodeIds.length = 0;
  manualEdgeWaypoints.length = 0;
  updateEdgeBuilder();
  renderMap();
}

function beginEdgeSelection() {
  edgeSelectionActive = true;
  edgeNodeIds.length = 0;
  manualEdgeWaypoints.length = 0;
  selectedCandidateId = null;
  elements.reviewDrawer.classList.remove('open');
  updateEdgeBuilder();
  renderMap();
  showToast('승인 노드를 순서대로 선택하십시오. 연결 후 마지막 노드에서 계속 이어집니다. Esc로 종료합니다.');
}

function toggleEdgeNode(candidate) {
  if (edgeCreationRunning) {
    showToast('현재 구간을 저장하고 있습니다. 잠시만 기다리십시오.');
    return;
  }
  if (candidate.entity_kind !== 'NODE' || !['APPROVED', 'MODIFIED'].includes(candidate.status) || !candidate.promoted_node_id) {
    showToast('엣지 끝점은 승인되어 라우팅 노드로 승격된 노드만 선택할 수 있습니다.', true);
    return;
  }
  const existingIndex = edgeNodeIds.indexOf(candidate.id);
  if (existingIndex >= 0) edgeNodeIds.splice(existingIndex, 1);
  else if (edgeNodeIds.length < 2) edgeNodeIds.push(candidate.id);
  else {
    showToast('현재 구간을 저장한 뒤 다음 노드를 선택할 수 있습니다.', true);
    return;
  }
  updateEdgeBuilder();
  renderMap();
  if (edgeNodeIds.length === 2) void createSelectedEdge();
}

function edgeApprovalKey(candidate) {
  if (candidate.entity_kind !== 'EDGE') return null;
  const payload = candidate.final_payload || candidate.original_payload || {};
  return payload.sourceKey || null;
}

function isAlreadyApprovedEdge(candidate, candidates = operationalCandidates()) {
  let index=approvalIndices.get(candidates);if(!index){index=makeApprovalIndex(candidates);approvalIndices.set(candidates,index);}
  return hasOtherApprovedEdge(candidate,index);
}

function isBulkApprovableCandidate(candidate, candidates = operationalCandidates()) {
  return candidate.status === 'CANDIDATE' && !isAlreadyApprovedEdge(candidate, candidates);
}

function updateBulkSelectionUi() {
  const candidates = operationalCandidates();
  const selectedInArea = candidates.filter((candidate) => areaSelectedIds.has(candidate.id));
  const selected = selectedInArea.filter((candidate) => isBulkApprovableCandidate(candidate, candidates));
  const excludedEdges = selectedInArea.filter((candidate) => candidate.entity_kind === 'EDGE' && isAlreadyApprovedEdge(candidate, candidates)).length;
  const nodes = selected.filter((candidate) => candidate.entity_kind === 'NODE').length;
  const edges = selected.length - nodes;
  elements.bulkSelection.hidden = selected.length === 0;
  elements.bulkSelectionCount.textContent = `${selected.length}개`;
  elements.bulkSelectionDetail.textContent = `노드 ${nodes} · 엣지 ${edges}${excludedEdges ? ` · 승인 엣지 제외 ${excludedEdges}` : ''}`;
  elements.bulkApprove.disabled = selected.length === 0;
}

function screenPoint(coordinate) {
  const width = (elements.mapStage.clientWidth||640);
  const height = (elements.mapStage.clientHeight||420);
  const centerWorld = worldPixel(currentCenter, currentZoom);
  const world = worldPixel(coordinate, currentZoom);
  return [width / 2 + world[0] - centerWorld[0], height / 2 + world[1] - centerWorld[1]];
}

function candidateTouchesBox(candidate, box) {
  const geometry = candidateGeometry(candidate);
  if (!geometry?.coordinates) return false;
  const coordinates = geometry.type === 'Point' ? [geometry.coordinates] : geometry.coordinates;
  const points = coordinates.map(screenPoint);
  if (points.some(([x, y]) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)) return true;
  if (geometry.type !== 'LineString') return false;
  return points.slice(1).some((point, index) => {
    const previous = points[index];
    return Math.max(previous[0], point[0]) >= box.left && Math.min(previous[0], point[0]) <= box.right
      && Math.max(previous[1], point[1]) >= box.top && Math.min(previous[1], point[1]) <= box.bottom;
  });
}

function drawSelectionBox() {
  elements.map.querySelector('.selection-box')?.remove();
  if (!selectionDrag) return;
  const rectangle = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  rectangle.setAttribute('class', 'selection-box');
  rectangle.setAttribute('x', Math.min(selectionDrag.startX, selectionDrag.currentX));
  rectangle.setAttribute('y', Math.min(selectionDrag.startY, selectionDrag.currentY));
  rectangle.setAttribute('width', Math.abs(selectionDrag.currentX - selectionDrag.startX));
  rectangle.setAttribute('height', Math.abs(selectionDrag.currentY - selectionDrag.startY));
  elements.map.append(rectangle);
}

function clearAreaSelection() {
  areaSelectedIds.clear();
  selectionDrag = null;
  elements.mapStage.classList.remove('selecting');
  renderMap();
  renderCandidates();
  updateBulkSelectionUi();
}

// Reference-only geometry is rendered below candidate layers. It is never
// placed in mapCoordinates(), inputPaths() or reviewed graph persistence.
function drawReferenceMap(project,width,height){
 const data=referenceContext;elements.mapStage.dataset.referenceStatus=data?'REFERENCE_ONLY':'UNAVAILABLE';if(!data||!elements.layers.reference.checked)return;
 const groups=new Map();
 const add=(kind,lines,closed=false)=>{
  for(const line of lines||[]){if(!Array.isArray(line)||line.length<2)continue;const points=line.map(project);if(points.some(p=>!p.every(Number.isFinite)))continue;
   if(points.every(p=>p[0]<-30)||points.every(p=>p[0]>width+30)||points.every(p=>p[1]<-30)||points.every(p=>p[1]>height+30))continue;
   const piece='M'+points.map(([x,y])=>x.toFixed(1)+','+y.toFixed(1)).join('L')+(closed?'Z':'');
   if(!groups.has(kind))groups.set(kind,[]);groups.get(kind).push(piece);
  }
 };
 const polys=g=>g?.type==='Polygon'?g.coordinates:g?.type==='MultiPolygon'?g.coordinates.flat():[];
 add('reference-boundary',polys(data.boundary),true);
 const near=data.surrounding;
 if(near?.routingEligible===false){add('reference-near-building',near.buildingPolygons,true);for(const [k,lines] of Object.entries(near.roads||{}))if(['MAJOR','LOCAL','WALK'].includes(k))add('reference-road-'+k.toLowerCase(),lines);}
 for(const space of data.publicSpaces||[])if(space.routingEligible===false)add('reference-space',polys(space.geometry),true);
 for(const f of data.footprints||[])add('reference-building',polys(f.geometry),true);
 for(const route of data.paths||[])add('reference-path-'+(route.kind==='STAIRS'?'stairs':'walk'),[route.coordinates]);
 for(const [className,parts] of groups){const el=document.createElementNS('http://www.w3.org/2000/svg','path');el.setAttribute('class','reference-geometry '+className);el.setAttribute('d',parts.join(''));el.setAttribute('fill-rule','evenodd');elements.map.append(el);}
 if(currentZoom>=17)for(const f of data.footprints||[]){const ring=polys(f.geometry)[0];if(!f.name||!ring?.length)continue;const x=ring.reduce((s,p)=>s+p[0],0)/ring.length,y=ring.reduce((s,p)=>s+p[1],0)/ring.length,[px,py]=project([x,y]);if(px<10||py<10||px>width-10||py>height-10)continue;const el=document.createElementNS('http://www.w3.org/2000/svg','text');el.setAttribute('x',px);el.setAttribute('y',py);el.setAttribute('class','reference-map-label');el.textContent=f.name;elements.map.append(el);}
}
function renderMap() {
  elements.map.replaceChildren();
  const fitRequired=!currentCenter||currentZoom==null;
  const coordinates=fitRequired?mapCoordinates():[];
  const hasOperationalGeometry=fitRequired?coordinates.length>0:inputPaths().length>0||operationalCandidates().some(c=>candidateGeometry(c)?.coordinates?.length);
  elements.mapEmpty.classList.toggle('visible', !hasOperationalGeometry);elements.mapEmpty.classList.toggle('reference-ready',Boolean(referenceContext&&elements.layers.reference.checked));
  const width = (elements.mapStage.clientWidth||640);
  const height = (elements.mapStage.clientHeight||420);
  if (!currentCenter || currentZoom == null) {
    const fitted = hasOperationalGeometry ? fittedView(coordinates, width, height) : { center: CAMPUS_CENTER, zoom: 17 };
    currentCenter = fitted.center;
    currentZoom = fitted.zoom;
  }
  elements.map.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const centerWorld = worldPixel(currentCenter, currentZoom);
  renderTiles(centerWorld, currentZoom, width, height);
  const project = (coordinate) => {
    const world = worldPixel(coordinate, currentZoom);
    return [width / 2 + world[0] - centerWorld[0], height / 2 + world[1] - centerWorld[1]];
  };
  drawReferenceMap(project,width,height);
  const polyline = (points, className) => {
    if (points.length < 2) return;
    const element = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    const projected=points.map(project);
    const pad=24;
    if(projected.every(p=>p[0]<-pad)||projected.every(p=>p[0]>width+pad)||projected.every(p=>p[1]<-pad)||projected.every(p=>p[1]>height+pad))return;
    element.setAttribute('points', projected.map((point) => point.join(',')).join(' '));
    element.setAttribute('class', className);
    elements.map.append(element);
  };
  if (elements.layers.source.checked) inputPaths().forEach((path) => polyline(path.coordinates || [], 'source-path'));
  if (edgeSelectionActive && edgeNodeIds.length) {
    const selectedNodes = edgeNodeIds
      .map((id) => candidateById(id))
      .filter(Boolean)
      .map((candidate) => candidateGeometry(candidate).coordinates);
    const previewCoordinates = [selectedNodes[0], ...manualEdgeWaypoints, ...selectedNodes.slice(1)];
    polyline(previewCoordinates, 'edge-preview');
    for (const waypoint of manualEdgeWaypoints) {
      const [x, y] = project(waypoint);
      const marker = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      marker.setAttribute('cx', x);
      marker.setAttribute('cy', y);
      marker.setAttribute('r', 4);
      marker.setAttribute('class', 'edge-waypoint');
      elements.map.append(marker);
    }
  }
  operationalCandidates().filter((candidate) => candidate.entity_kind === 'EDGE' && isLayerVisible(candidate)).forEach((candidate) => {
    const geometry = candidateGeometry(candidate);
    if (geometry?.coordinates) polyline(geometry.coordinates, `edge-path status-${candidate.status.toLowerCase()}${areaSelectedIds.has(candidate.id) ? ' area-selected' : ''}`);
  });
  operationalCandidates().filter((candidate) => candidate.entity_kind === 'NODE' && isLayerVisible(candidate)).forEach((candidate) => {
    const geometry = candidateGeometry(candidate);
    if (!geometry?.coordinates) return;
    const [x, y] = project(geometry.coordinates);
    if(x < -24 || x > width+24 || y < -24 || y > height+24)return;
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    const radius = (currentZoom <= 15 ? 3 : currentZoom <= 17 ? 4 : 5) + (candidate.status === 'CANDIDATE' ? 1 : 0);
    circle.setAttribute('cx', x);
    circle.setAttribute('cy', y);
    circle.setAttribute('r', radius);
    const hit = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    hit.setAttribute('cx', x);
    hit.setAttribute('cy', y);
    hit.setAttribute('r', Math.max(11, radius + 7));
    hit.setAttribute('class', 'candidate-hit');
    hit.setAttribute('data-candidate-id', candidate.id);
    const handleCandidateClick = (event) => {
      event.stopPropagation();
      if (edgeSelectionActive) toggleEdgeNode(candidate);
      else selectCandidate(candidate.id, true);
    };
    hit.addEventListener('click', handleCandidateClick);
    elements.map.append(hit);
    circle.setAttribute('class', `candidate ${candidate.status.toLowerCase()}${selectedCandidateId === candidate.id ? ' selected' : ''}${areaSelectedIds.has(candidate.id) ? ' area-selected' : ''}${edgeNodeIds.includes(candidate.id) ? ' edge-endpoint' : ''}`);
    circle.setAttribute('data-candidate-id', candidate.id);
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = `${candidate.entity_kind} · ${Math.round(candidate.candidate_score * 100)}% · ${candidate.status}`;
    circle.append(title);
    circle.addEventListener('click', handleCandidateClick);
    elements.map.append(circle);
  });
  elements.zoomLevel.textContent = `Z${currentZoom}${currentZoom > maxTileZoom ? ' · 정밀 확대' : ''}`;
}

function statusClass(status) {
  if (status === 'CANDIDATE') return 'review';
  if (status === 'REJECTED') return 'blocked';
  return 'ready';
}

function renderCandidates() {
  const normalizedSearch = candidateSearch.trim().toLowerCase();
  const rows = operationalCandidates()
    .filter((candidate) => activeFilter === 'ALL' || candidate.entity_kind === activeFilter)
    .filter((candidate) => activeStatusFilter === 'ALL' || candidate.status === activeStatusFilter)
    .filter((candidate) => {
      if (!normalizedSearch) return true;
      const payload = candidate.final_payload || candidate.original_payload || {};
      const searchText = [
        candidate.id, candidate.entity_kind, candidate.status, candidate.latest_reason,
        ...(candidate.feature_set?.signals || []), ...candidatePathIds(candidate),
        payload.kind, payload.geometryMode
      ].filter(Boolean).join(' ').toLowerCase();
      return searchText.includes(normalizedSearch);
    })
    .sort((first, second) => {
      if (first.id === selectedCandidateId) return -1;
      if (second.id === selectedCandidateId) return 1;
      return new Date(second.created_at).getTime() - new Date(first.created_at).getTime();
    });
  const visibleRows = rows.slice(0, candidateDisplayLimit);
  elements.body.replaceChildren();
  elements.empty.hidden = rows.length > 0;
  elements.reviewResultCount.textContent = `${rows.length.toLocaleString('ko-KR')}건 · ${Math.min(visibleRows.length, rows.length).toLocaleString('ko-KR')}건 표시`;
  elements.loadMoreCandidates.hidden = visibleRows.length >= rows.length;
  elements.loadMoreCandidates.textContent = `후보 ${Math.min(candidatePageSize, rows.length - visibleRows.length)}건 더 보기`;
  for (const candidate of visibleRows) {
    const card = document.createElement('article');
    card.id = `candidate-${candidate.id}`;
    card.className = `candidate-card${selectedCandidateId === candidate.id || areaSelectedIds.has(candidate.id) ? ' selected' : ''}`;
    card.addEventListener('click', (event) => { if (!event.target.closest('button')) selectCandidate(candidate.id); });
    const top = document.createElement('div');
    top.className = 'candidate-card-top';
    const identity = document.createElement('div');
    const kind = document.createElement('span');
    kind.className = 'candidate-kind';
    kind.textContent = candidate.entity_kind;
    const shortId = document.createElement('code');
    shortId.textContent = `#${candidate.id.slice(0, 8)}`;
    kind.append(shortId);
    const score = document.createElement('span');
    score.className = 'candidate-score';
    score.textContent = `${Math.round(candidate.candidate_score * 100)}%`;
    identity.append(kind, score);
    const status = document.createElement('span');
    status.className = `status-label ${statusClass(candidate.status)}`;
    status.textContent = candidate.status;
    top.append(identity, status);
    const signals = document.createElement('div');
    signals.className = 'signal-list';
    const candidateSignals = candidate.feature_set?.signals || [];
    for (const signal of candidateSignals.slice(0, 4)) {
      const tag = document.createElement('span');
      tag.textContent = signal;
      signals.append(tag);
    }
    if (candidateSignals.length > 4) {
      const more = document.createElement('span');
      more.textContent = `+${candidateSignals.length - 4}`;
      signals.append(more);
    }
    const geometry = candidateGeometry(candidate);
    const coordinate = geometry?.type === 'Point' ? geometry.coordinates : geometry?.coordinates?.[0];
    const meta = document.createElement('div');
    meta.className = 'candidate-meta';
    const location = document.createElement('span');
    location.textContent = coordinate ? `${Number(coordinate[1]).toFixed(6)}, ${Number(coordinate[0]).toFixed(6)}` : '좌표 없음';
    const created = document.createElement('span');
    created.textContent = new Date(candidate.created_at).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    meta.append(location, created);
    const promoted = document.createElement('div');
    promoted.className = 'promoted';
    promoted.textContent = candidate.promoted_node_id
      ? `확정 노드 ${candidate.promoted_node_id.slice(0, 8)}`
      : candidate.promoted_edge_id
        ? `확정 엣지 ${candidate.promoted_edge_id.slice(0, 8)}`
        : '확정 그래프 미반영';
    const actions = document.createElement('div');
    actions.className = 'review-actions';
    const approve = document.createElement('button');
    approve.className = 'approve';
    approve.textContent = '승인 및 확정';
    const alreadyApprovedEdge = isAlreadyApprovedEdge(candidate);
    approve.disabled = candidate.status !== 'CANDIDATE' || alreadyApprovedEdge;
    approve.title = alreadyApprovedEdge ? '동일한 엣지가 이미 승인되어 승인 대상에서 제외되었습니다.'
      : approve.disabled ? '이미 검토가 완료되었습니다.' : '결정 이력을 기록하고 확정 그래프에 반영합니다.';
    approve.addEventListener('click', () => review(candidate.id, 'APPROVED'));
    const reject = document.createElement('button');
    reject.className = 'reject';
    reject.textContent = '거절';
    reject.disabled = candidate.status !== 'CANDIDATE';
    reject.title = reject.disabled ? '이미 검토가 완료되었습니다.' : '거절 피드백을 append-only 이력으로 기록합니다.';
    reject.addEventListener('click', () => review(candidate.id, 'REJECTED'));
    actions.append(approve, reject);
    card.append(top, signals, meta, promoted, actions);
    elements.body.append(card);
  }
}

function renderJobs() {
  elements.jobs.replaceChildren();
  const jobs = dashboard?.jobs || [];
  if (!jobs.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = '실행 기록 없음';
    elements.jobs.append(empty);
    return;
  }
  for (const job of jobs.slice(0, 6)) {
    const item = document.createElement('div');
    item.className = 'job-item';
    const title = document.createElement('strong');
    title.textContent = job.job_type.replaceAll('_', ' ');
    const detail = document.createElement('small');
    detail.textContent = `${job.status} · ${new Date(job.created_at).toLocaleString('ko-KR')}`;
    item.append(title, detail);
    elements.jobs.append(item);
  }
}

function render() {
  const candidates = operationalCandidates();
  const count = (predicate) => candidates.filter(predicate).length;
  setText('node-count', count((candidate) => candidate.entity_kind === 'NODE'));
  setText('edge-count', count((candidate) => candidate.entity_kind === 'EDGE'));
  setText('pending-count', count((candidate) => candidate.status === 'CANDIDATE'));
  setText('drawer-pending-count', count((candidate) => candidate.status === 'CANDIDATE'));
  setText('approved-count', count((candidate) => ['APPROVED', 'MODIFIED'].includes(candidate.status)));
  setText('rejected-count', count((candidate) => candidate.status === 'REJECTED'));
  setText('review-count-badge', count((candidate) => candidate.status === 'CANDIDATE'));
  const hiddenCount = (dashboard?.candidates || []).length - candidates.length;
  elements.hiddenSampleCount.hidden = hiddenCount === 0;
  elements.hiddenSampleCount.textContent = `개발 검증용 후보 ${hiddenCount}건은 운영 지도·통계에서 제외됨`;
  const approvedNodes = count((candidate) => candidate.entity_kind === 'NODE' && ['APPROVED', 'MODIFIED'].includes(candidate.status) && candidate.promoted_node_id);
  elements.generateEdge.disabled = approvedNodes < 2;
  elements.connectAdjacent.disabled = approvedNodes < 2;
  elements.generateEdge.title = approvedNodes < 2 ? '승인되어 승격된 노드가 2개 이상 필요합니다. 운영 후보만 집계합니다.' : '사용자가 승인 노드 두 개와 연결 형상을 직접 선택합니다.';
  elements.connectAdjacent.title = approvedNodes < 2 ? '승인되어 승격된 노드가 2개 이상 필요합니다.' : 'DB에 저장된 동일 경로에서 서로 인접한 승인 노드를 엣지 후보로 연결합니다.';
  elements.edgeActionHint.textContent = approvedNodes < 2
    ? `승인된 노드가 ${approvedNodes}개입니다. 2개 이상 필요합니다.`
    : `연결 가능한 승인 노드 ${approvedNodes.toLocaleString('ko-KR')}개`;
  elements.connection.className = 'connection-chip ready';
  elements.connection.innerHTML = '<i></i> LOCAL DB READY';
  document.getElementById('checked-at').textContent = `최근 확인 ${new Date().toLocaleTimeString('ko-KR')}`;
  renderMap();
  renderCandidates();
  renderJobs();
  updateBulkSelectionUi();
  updateEdgeBuilder();
}

async function refresh(quiet = false) {
  elements.refresh.disabled = true;
  try {
    dashboard = await requestJson('/api/local/outdoor-candidates');
    render();
    // External OSM requests require the operator's explicit source action.
    // Bundled reference geometry makes an empty candidate list usable offline.
    if (!quiet) showToast('Phase 4 상태를 새로고침했습니다.');
  } catch (error) {
    elements.connection.className = 'connection-chip error';
    elements.connection.innerHTML = '<i></i> LOCAL DB ERROR';
    showToast(error.message, true);
  } finally {
    elements.refresh.disabled = false;
  }
}

async function loadOsmPaths(automatic = false) {
  elements.loadOsm.disabled = true;
  elements.loadOsm.textContent = 'OSM 경로 조회 중…';
  try {
    const result = await requestJson('/api/local/outdoor-candidates/osm-paths', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Local-Validation': 'true' },
      body: JSON.stringify({ bbox: currentMapBbox() })
    });
    elements.input.value = JSON.stringify(result.paths, null, 2);
    renderMap();
    const collectionStatus = result.externalRequestCount === 0
      ? 'DB 수집 범위가 충족되어 외부 조회를 생략했습니다.'
      : `미수집 영역 ${result.externalRequestCount}개만 조회하고 신규 경로 ${result.newStoredPathCount ?? result.paths.length}개를 저장했습니다.`;
    showToast(`OSM 경로 ${result.paths.length}개를 불러왔습니다. ${collectionStatus}`);
  } catch (error) {
    showToast(`${error.message}${automatic ? ' 상단 버튼으로 다시 시도할 수 있습니다.' : ''}`, true);
  } finally {
    elements.loadOsm.disabled = false;
    elements.loadOsm.textContent = '현재 화면 미수집 OSM 경로 확인';
  }
}

async function generateNodes() {
  let paths;
  try {
    paths = JSON.parse(elements.input.value);
    if (!Array.isArray(paths) || paths.length === 0) throw new Error('empty');
  } catch {
    showToast('공식 보행로 Geometry JSON을 먼저 입력하십시오.', true);
    return;
  }
  elements.generateNode.disabled = true;
  elements.generateNode.textContent = '후보 생성 진행 중…';
  try {
    const started = await requestJson('/api/local/outdoor-candidates/generate-nodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Local-Validation': 'true' },
      body: JSON.stringify({
        paths,
        options: {
          candidateMode: 'INTERSECTIONS_ONLY',
          turnThresholdDeg: Number(document.getElementById('turn-threshold').value),
          mergeDistanceM: Number(document.getElementById('merge-distance').value)
        }
      })
    });
    elements.generationProgress.hidden = false;
    elements.generationProgress.className = 'generation-progress';
    let result;
    while (true) {
      result = await requestJson(`/api/local/outdoor-candidates/jobs/${encodeURIComponent(started.jobId)}`);
      renderGenerationProgress(result);
      if (result.status === 'SUCCEEDED') break;
      if (result.status === 'FAILED' || result.status === 'CANCELLED') throw new Error(result.message || '후보 생성 작업이 실패했습니다.');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    showToast(`${result.candidateCount}개 노드 후보를 검토함에 저장했습니다.`);
    elements.reviewDrawer.classList.add('open');
    await refresh(true);
  } catch (error) {
    elements.generationProgress.hidden = false;
    elements.generationProgress.className = 'generation-progress failed';
    elements.generationStage.textContent = '작업 실패';
    elements.generationMessage.textContent = error.message;
    showToast(error.message, true);
  } finally {
    elements.generateNode.disabled = false;
    elements.generateNode.textContent = '경로 교차점 후보 생성';
  }
}

function formatJobDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 60) return `${Math.max(0, seconds || 0)}초`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}분 ${seconds % 60}초`;
}

function renderGenerationProgress(job) {
  const progress = Math.max(0, Math.min(100, Number(job.progress) || 0));
  elements.generationProgress.hidden = false;
  elements.generationProgress.className = `generation-progress${job.status === 'SUCCEEDED' ? ' completed' : ''}`;
  elements.generationStage.textContent = job.stage === 'INTERSECTION_ANALYSIS' ? '경로 교차 분석'
    : job.stage === 'CANDIDATE_BUILDING' ? '후보 판정'
      : job.stage === 'SAVING' ? 'DB 저장'
        : job.status === 'SUCCEEDED' ? '생성 완료' : '작업 준비';
  elements.generationPercent.textContent = `${progress}%`;
  elements.generationProgressBar.style.width = `${progress}%`;
  elements.generationProgressBar.parentElement.setAttribute('aria-valuenow', String(progress));
  elements.generationMessage.textContent = job.message;
  elements.generationElapsed.textContent = `경과 ${formatJobDuration(job.elapsedSeconds)}`;
  elements.generationRemaining.textContent = job.estimatedRemainingSeconds
    ? `예상 약 ${formatJobDuration(job.estimatedRemainingSeconds)} 남음`
    : (job.status === 'SUCCEEDED' ? '완료' : '예상 시간 계산 중');
}

async function createSelectedEdge() {
  if (edgeNodeIds.length !== 2 || edgeCreationRunning) return;
  const fromCandidateId = edgeNodeIds[0];
  const toCandidateId = edgeNodeIds[1];
  edgeCreationRunning = true;
  elements.createEdge.disabled = true;
  try {
    const result = await requestJson('/api/local/outdoor-candidates/generate-edges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Local-Validation': 'true' },
      body: JSON.stringify({
        fromCandidateId,
        toCandidateId,
        geometryMode: elements.edgeGeometryMode.value,
        waypoints: elements.edgeGeometryMode.value === 'DIRECT' ? manualEdgeWaypoints : []
      })
    });
    if (edgeSelectionActive) edgeNodeIds.splice(0, edgeNodeIds.length, toCandidateId);
    else edgeNodeIds.length = 0;
    manualEdgeWaypoints.length = 0;
    showToast(edgeSelectionActive
      ? (result.geometryMode === 'OSM_PATH'
          ? 'OSM 경로 구간을 저장했습니다. 마지막 노드에서 다음 연결을 계속 선택하십시오.'
          : '현재 구간을 저장했습니다. 마지막 노드에서 다음 연결을 계속 선택하십시오.')
      : '현재 구간을 저장하고 연결 작업을 종료했습니다.');
    await refresh(true);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    edgeCreationRunning = false;
    updateEdgeBuilder();
    renderMap();
  }
}

async function connectAdjacentNodes() {
  elements.connectAdjacent.disabled = true;
  const originalLabel = elements.connectAdjacent.textContent;
  elements.connectAdjacent.textContent = '인접 노드 분석 중…';
  try {
    const result = await requestJson('/api/local/outdoor-candidates/connect-adjacent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Local-Validation': 'true' },
      body: '{}'
    });
    const failureMessage = result.failedCount ? ` · 실패 ${result.failedCount}건` : '';
    showToast(`저장 경로 인접 쌍 ${result.adjacentPairCount}건 중 신규 엣지 후보 ${result.createdCount}건을 만들었습니다. 기존 ${result.skippedCount}건${failureMessage}`, result.failedCount > 0);
    await refresh(true);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    elements.connectAdjacent.textContent = originalLabel;
    const approvedNodes = operationalCandidates().filter((candidate) => candidate.entity_kind === 'NODE' && ['APPROVED', 'MODIFIED'].includes(candidate.status) && candidate.promoted_node_id).length;
    elements.connectAdjacent.disabled = approvedNodes < 2;
  }
}

async function review(candidateId, decision) {
  const label = decision === 'APPROVED' ? '승인' : '거절';
  if (!confirm(`이 후보를 ${label}하시겠습니까? 결정 기록은 삭제할 수 없습니다.`)) return;
  try {
    await requestJson('/api/local/outdoor-candidates/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Local-Validation': 'true' },
      body: JSON.stringify({ candidateId, decision, reason: `관리자 로컬 평가 ${label}` })
    });
    showToast(`후보를 ${label}했습니다.`);
    await refresh(true);
  } catch (error) {
    showToast(error.message, true);
  }
}

async function bulkApproveSelection() {
  const candidates = operationalCandidates();
  const selectedInArea = candidates.filter((candidate) => areaSelectedIds.has(candidate.id));
  const excludedBeforeStart = selectedInArea.filter((candidate) => candidate.entity_kind === 'EDGE' && isAlreadyApprovedEdge(candidate, candidates)).length;
  const selected = selectedInArea
    .filter((candidate) => isBulkApprovableCandidate(candidate, candidates))
    .sort((first, second) => (first.entity_kind === 'NODE' ? 0 : 1) - (second.entity_kind === 'NODE' ? 0 : 1));
  if (!selected.length) return;
  const nodeCount = selected.filter((candidate) => candidate.entity_kind === 'NODE').length;
  const edgeCount = selected.length - nodeCount;
  if (!confirm(`선택 영역의 승인 대상 ${selected.length}개를 승인하시겠습니까?\n노드 ${nodeCount}개 · 엣지 ${edgeCount}개${excludedBeforeStart ? ` · 이미 승인된 엣지 제외 ${excludedBeforeStart}개` : ''}\n개수 제한 없이 순차 처리하며 각 후보에 삭제 불가능한 승인 이력이 기록됩니다.`)) return;
  const batchId = `SHIFT-DRAG-${Date.now()}`;
  let approved = 0;
  let skipped = excludedBeforeStart;
  const failed = [];
  elements.bulkApprove.disabled = true;
  for (const [index, candidate] of selected.entries()) {
    elements.bulkApprove.textContent = `승인 중 ${index + 1}/${selected.length}`;
    try {
      await requestJson('/api/local/outdoor-candidates/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Local-Validation': 'true' },
        body: JSON.stringify({
          candidateId: candidate.id,
          decision: 'APPROVED',
          reason: `관리자 Ctrl+드래그 영역 일괄 승인 (${batchId})`
        })
      });
      approved += 1;
      areaSelectedIds.delete(candidate.id);
    } catch (error) {
      if (error.code === 'EDGE_ALREADY_APPROVED' || /이미 검토가 완료/.test(error.message)) {
        skipped += 1;
        areaSelectedIds.delete(candidate.id);
      } else failed.push(`${candidate.id.slice(0, 8)}: ${error.message}`);
    }
  }
  elements.bulkApprove.textContent = '선택 후보 일괄 승인';
  await refresh(true);
  showToast(failed.length
    ? `${approved}개 승인 · ${skipped}개 제외 · ${failed.length}개 실패했습니다. 실패 후보는 선택 상태로 유지됩니다.`
    : `${approved}개 승인 완료${skipped ? ` · 이미 승인된 대상 ${skipped}개 제외` : ''}`, failed.length > 0);
}

async function createManualNodeAt(screenX, screenY) {
  const rect = elements.mapStage.getBoundingClientRect();
  const centerWorld = worldPixel(currentCenter, currentZoom);
  const clickedCoordinate = coordinateFromWorld([
    centerWorld[0] + screenX - rect.left - rect.width / 2,
    centerWorld[1] + screenY - rect.top - rect.height / 2
  ], currentZoom);
  const clickedWorld = worldPixel(clickedCoordinate, currentZoom);
  let nearest = null;
  for (const path of inputPaths()) {
    for (let index = 0; index < (path.coordinates || []).length - 1; index += 1) {
      const start = worldPixel(path.coordinates[index], currentZoom);
      const end = worldPixel(path.coordinates[index + 1], currentZoom);
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      const lengthSquared = dx * dx + dy * dy;
      const fraction = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((clickedWorld[0] - start[0]) * dx + (clickedWorld[1] - start[1]) * dy) / lengthSquared));
      const snappedWorld = [start[0] + fraction * dx, start[1] + fraction * dy];
      const distancePx = Math.hypot(clickedWorld[0] - snappedWorld[0], clickedWorld[1] - snappedWorld[1]);
      if (!nearest || distancePx < nearest.distancePx) nearest = { path, index, fraction, snappedWorld, distancePx };
    }
  }
  if (!nearest || nearest.distancePx > 18) {
    showToast('노드 후보는 입력된 보행 경로 위에서만 추가할 수 있습니다. 경로에 더 가깝게 더블클릭하십시오.', true);
    return;
  }
  const coordinate = coordinateFromWorld(nearest.snappedWorld, currentZoom);
  const sourceCoordinates = nearest.path.coordinates.map((point) => [...point]);
  let sourceIndex;
  if (nearest.fraction < 1e-6) sourceIndex = nearest.index;
  else if (nearest.fraction > 1 - 1e-6) sourceIndex = nearest.index + 1;
  else {
    sourceIndex = nearest.index + 1;
    sourceCoordinates.splice(sourceIndex, 0, coordinate);
  }
  try {
    const result = await requestJson('/api/local/outdoor-candidates/manual-node', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Local-Validation': 'true' },
      body: JSON.stringify({
        coordinate,
        pathRef: { pathId: nearest.path.id, sourceIndex },
        sourcePath: { id: nearest.path.id, coordinates: sourceCoordinates }
      })
    });
    selectedCandidateId = result.candidateId;
    showToast('더블클릭 지점을 수동 노드 후보로 추가했습니다. 승인 전까지 경로 그래프에는 반영되지 않습니다.');
    await refresh(true);
  } catch (error) {
    showToast(error.message, true);
  }
}

function zoomAt(screenX, screenY, nextZoom) {
  if (!currentCenter || currentZoom == null) return;
  const rect = elements.mapStage.getBoundingClientRect();
  const offset = [screenX - rect.left - rect.width / 2, screenY - rect.top - rect.height / 2];
  const oldCenterWorld = worldPixel(currentCenter, currentZoom);
  const anchorCoordinate = coordinateFromWorld([oldCenterWorld[0] + offset[0], oldCenterWorld[1] + offset[1]], currentZoom);
  const anchorWorldAtNewZoom = worldPixel(anchorCoordinate, nextZoom);
  currentCenter = coordinateFromWorld([anchorWorldAtNewZoom[0] - offset[0], anchorWorldAtNewZoom[1] - offset[1]], nextZoom);
  currentZoom = nextZoom;
  scheduleMapRender();
}

function zoomCentered(nextZoom) {
  const rect = elements.mapStage.getBoundingClientRect();
  zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, nextZoom);
}

elements.mapStage.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !currentCenter || currentZoom == null || event.target.closest('.map-controls')) return;
  if (edgeSelectionActive && event.ctrlKey && !event.target.closest('.candidate,.candidate-hit')) {
    event.preventDefault();
    if (edgeNodeIds.length !== 1) {
      showToast('첫 번째 승인 노드를 선택한 뒤 경유점을 추가하십시오.', true);
      return;
    }
    if (elements.edgeGeometryMode.value !== 'DIRECT') {
      showToast('OSM 경로 모드에서는 수동 경유점을 추가하지 않습니다.', true);
      return;
    }
    const rect = elements.mapStage.getBoundingClientRect();
    const centerWorld = worldPixel(currentCenter, currentZoom);
    const coordinate = coordinateFromWorld([
      centerWorld[0] + event.clientX - rect.left - rect.width / 2,
      centerWorld[1] + event.clientY - rect.top - rect.height / 2
    ], currentZoom);
    manualEdgeWaypoints.push(coordinate);
    updateEdgeBuilder();
    renderMap();
    showToast(`수동 경유점 ${manualEdgeWaypoints.length}개`);
    return;
  }
  if (event.shiftKey) {
    const rect = elements.mapStage.getBoundingClientRect();
    areaSelectedIds.clear();
    selectionDrag = {
      pointerId: event.pointerId,
      startX: event.clientX - rect.left,
      startY: event.clientY - rect.top,
      currentX: event.clientX - rect.left,
      currentY: event.clientY - rect.top
    };
    elements.mapStage.setPointerCapture(event.pointerId);
    elements.mapStage.classList.add('selecting');
    drawSelectionBox();
    updateBulkSelectionUi();
    return;
  }
  if (event.target.closest('.candidate,.candidate-hit')) return;
  elements.mapStage.setPointerCapture(event.pointerId);
  dragState = {
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    offsetX: 0,
    offsetY: 0,
    centerWorld: worldPixel(currentCenter, currentZoom)
  };
  elements.mapStage.classList.add('dragging');
});
elements.mapStage.addEventListener('pointermove', (event) => {
  const rect = elements.mapStage.getBoundingClientRect();
  const activeDrag = dragState?.pointerId === event.pointerId;
  if (activeDrag) {
    dragState.offsetX = event.clientX - dragState.x;
    dragState.offsetY = event.clientY - dragState.y;
  }
  const centerWorld = dragState
    ? [dragState.centerWorld[0] - dragState.offsetX, dragState.centerWorld[1] - dragState.offsetY]
    : worldPixel(currentCenter, currentZoom);
  const coordinate = coordinateFromWorld([centerWorld[0] + event.clientX - rect.left - rect.width / 2, centerWorld[1] + event.clientY - rect.top - rect.height / 2], currentZoom);
  elements.cursorCoordinate.textContent = `${coordinate[1].toFixed(6)}, ${coordinate[0].toFixed(6)}`;
  if (selectionDrag?.pointerId === event.pointerId) {
    selectionDrag.currentX = event.clientX - rect.left;
    selectionDrag.currentY = event.clientY - rect.top;
    drawSelectionBox();
    return;
  }
  if (!activeDrag) return;
  scheduleDragPreview();
});
function finishInteraction(event) {
  if (selectionDrag?.pointerId === event.pointerId) {
    const box = {
      left: Math.min(selectionDrag.startX, selectionDrag.currentX),
      right: Math.max(selectionDrag.startX, selectionDrag.currentX),
      top: Math.min(selectionDrag.startY, selectionDrag.currentY),
      bottom: Math.max(selectionDrag.startY, selectionDrag.currentY)
    };
    if (box.right - box.left >= 5 && box.bottom - box.top >= 5) {
      const candidates = operationalCandidates();
      candidates
        .filter((candidate) => isBulkApprovableCandidate(candidate, candidates) && candidateTouchesBox(candidate, box))
        .forEach((candidate) => areaSelectedIds.add(candidate.id));
    }
    selectionDrag = null;
    elements.mapStage.classList.remove('selecting');
    renderMap();
    renderCandidates();
    updateBulkSelectionUi();
    if (!areaSelectedIds.size) showToast('선택 영역 안에 검토 대기 후보가 없습니다.');
    return;
  }
  if (dragState?.pointerId === event.pointerId) {
    const completedDrag = dragState;
    currentCenter = coordinateFromWorld([
      completedDrag.centerWorld[0] - completedDrag.offsetX,
      completedDrag.centerWorld[1] - completedDrag.offsetY
    ], currentZoom);
    dragState = null;
    clearDragPreview();
    renderMap();
  }
  elements.mapStage.classList.remove('dragging');
}
elements.mapStage.addEventListener('pointerup', finishInteraction);
elements.mapStage.addEventListener('pointercancel', (event) => {
  if (selectionDrag?.pointerId === event.pointerId) clearAreaSelection();
  else finishInteraction(event);
});
elements.mapStage.addEventListener('wheel', (event) => {
  event.preventDefault();
  wheelAccumulator += event.deltaY;
  if (Math.abs(wheelAccumulator) < 45) return;
  const direction = wheelAccumulator < 0 ? 1 : -1;
  wheelAccumulator = 0;
  zoomAt(event.clientX, event.clientY, Math.max(minZoom, Math.min(maxZoom, currentZoom + direction)));
}, { passive: false });
elements.mapStage.addEventListener('dblclick', (event) => {
  event.preventDefault();
  createManualNodeAt(event.clientX, event.clientY);
});

elements.refresh.addEventListener('click', () => refresh());
elements.loadOsm.addEventListener('click', () => loadOsmPaths(false));
elements.bulkApprove.addEventListener('click', bulkApproveSelection);
elements.bulkClear.addEventListener('click', clearAreaSelection);
elements.generateNode.addEventListener('click', generateNodes);
elements.generateEdge.addEventListener('click', beginEdgeSelection);
elements.connectAdjacent.addEventListener('click', connectAdjacentNodes);
elements.createEdge.addEventListener('click', createSelectedEdge);
elements.cancelEdge.addEventListener('click', stopEdgeSelection);
elements.edgeGeometryMode.addEventListener('change', () => {
  if (elements.edgeGeometryMode.value === 'OSM_PATH' && manualEdgeWaypoints.length) {
    manualEdgeWaypoints.length = 0;
    showToast('OSM 경로 모드로 전환하여 수동 경유점을 초기화했습니다.');
  }
  updateEdgeBuilder();
  renderMap();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (elements.sourceDialog.open) {
    event.preventDefault();
    elements.sourceDialog.close();
    return;
  }
  if (elements.reviewDrawer.classList.contains('open')) {
    elements.reviewDrawer.classList.remove('open');
    return;
  }
  if (edgeSelectionActive) {
    stopEdgeSelection();
    showToast('연속 연결 작업을 종료했습니다.');
    return;
  }
  if (selectionDrag || areaSelectedIds.size) clearAreaSelection();
});
document.getElementById('open-source-btn').addEventListener('click', () => elements.sourceDialog.showModal());
document.getElementById('apply-source-btn').addEventListener('click', () => {
  currentCenter = null;
  currentZoom = null;
  elements.sourceDialog.close();
  renderMap();
});
document.getElementById('open-review-btn').addEventListener('click', () => {
  elements.reviewDrawer.classList.add('open');
  elements.reviewDrawer.scrollTop = 0;
  requestAnimationFrame(() => elements.reviewSearch.focus());
});
document.getElementById('close-review-btn').addEventListener('click', () => elements.reviewDrawer.classList.remove('open'));
document.getElementById('zoom-in').addEventListener('click', () => zoomCentered(Math.min(maxZoom, currentZoom + 1)));
document.getElementById('zoom-out').addEventListener('click', () => zoomCentered(Math.max(minZoom, currentZoom - 1)));
document.getElementById('zoom-fit').addEventListener('click', () => { currentCenter = null; currentZoom = null; renderMap(); });
document.querySelector('.map-controls').addEventListener('pointerdown', (event) => event.stopPropagation());
Object.values(elements.layers).forEach((checkbox) => checkbox.addEventListener('change', renderMap));
document.querySelectorAll('[data-filter]').forEach((button) => button.addEventListener('click', () => {
  activeFilter = button.dataset.filter;
  candidateDisplayLimit = candidatePageSize;
  elements.reviewDrawer.scrollTop = 0;
  document.querySelectorAll('[data-filter]').forEach((item) => item.classList.toggle('active', item === button));
  renderCandidates();
}));
elements.reviewStatusFilter.addEventListener('change', () => {
  activeStatusFilter = elements.reviewStatusFilter.value;
  candidateDisplayLimit = candidatePageSize;
  elements.reviewDrawer.scrollTop = 0;
  renderCandidates();
});
elements.reviewSearch.addEventListener('input', () => {
  candidateSearch = elements.reviewSearch.value;
  candidateDisplayLimit = candidatePageSize;
  elements.reviewDrawer.scrollTop = 0;
  renderCandidates();
});
elements.reviewClearFilters.addEventListener('click', () => {
  activeFilter = 'ALL';
  activeStatusFilter = 'CANDIDATE';
  candidateSearch = '';
  candidateDisplayLimit = candidatePageSize;
  selectedCandidateId = null;
  elements.reviewSearch.value = '';
  elements.reviewStatusFilter.value = 'CANDIDATE';
  elements.reviewDrawer.scrollTop = 0;
  document.querySelectorAll('[data-filter]').forEach((item) => item.classList.toggle('active', item.dataset.filter === 'ALL'));
  renderMap();
  renderCandidates();
});
elements.loadMoreCandidates.addEventListener('click', () => {
  candidateDisplayLimit += candidatePageSize;
  renderCandidates();
});
new ResizeObserver(scheduleMapRender).observe(elements.mapStage);
void loadReferenceContextData().then(data=>{referenceContext=data;renderMap();}).catch(()=>{elements.mapStage.dataset.referenceStatus='UNAVAILABLE';});
refresh(true);

// Preserve map visibility on narrow displays; review controls remain available.
const mobileControlToggle=document.getElementById('mobile-control-toggle');
const mobileControlPanel=document.getElementById('map-control-panel');
mobileControlToggle?.addEventListener('click',()=>{const collapsed=mobileControlPanel.classList.toggle('mobile-collapsed');mobileControlToggle.setAttribute('aria-expanded',String(!collapsed));mobileControlToggle.textContent=collapsed?'검토 도구 펼치기':'검토 도구 접기';});
