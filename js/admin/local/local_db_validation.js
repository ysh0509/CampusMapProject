const elements = {
  connection: document.getElementById('connection-chip'),
  checkedAt: document.getElementById('checked-at'),
  refresh: document.getElementById('refresh-btn'),
  run: document.getElementById('run-btn'),
  toast: document.getElementById('toast'),
  schemaBody: document.getElementById('schema-table-body'),
  migrationBody: document.getElementById('migration-table-body'),
  validationBody: document.getElementById('validation-table-body'),
  validationTable: document.getElementById('validation-table'),
  validationEmpty: document.getElementById('validation-empty')
};

const LOCAL_API_ORIGIN = '';

const tableRoles = {
  service_areas: '필동·장충동 외부 길찾기 허용 범위',
  campuses: '캠퍼스 경계와 기준 시간대',
  buildings: '건물 위치·footprint',
  floors: '건물 층과 로컬 원점',
  spaces: '강의실·복도 등 공간 Entity',
  routing_nodes: '승인된 통합 Routing Node',
  routing_edges: '승인된 정적 Routing Edge',
  candidates: '자동 분석 후보 검토 큐',
  candidate_decisions: '승인·거절·수정 불변 이력',
  route_edge_state: '추후 동적 상태 연동 경계 · 현재 비활성',
  congestion_observations: '추후 혼잡도 공급자 연동 경계 · 현재 비활성',
  floor_plans: '평면도 원본 버전',
  processing_jobs: '분석·처리 작업 상태',
  audit_events: 'Append-only 감사 기록'
};

let migrationPlan = null;
let activePlan = 'core';
let toastTimer = null;

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = String(value ?? '—');
}

function showToast(message, error = false) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.className = `toast show${error ? ' error' : ''}`;
  toastTimer = setTimeout(() => { elements.toast.className = 'toast'; }, 3200);
}

function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('ko-KR', {
    dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Seoul'
  }).format(new Date(value));
}

function renderCampusScope(campuses, connection) {
  const campus = campuses.find((item) => item.code === 'DGU-SEOUL');
  setText('campus-name', campus?.name || '미등록');
  setText('campus-code', campus?.code || '—');
  setText('campus-building-count', campus?.building_count ?? 0);
  setText('campus-service-areas', (campus?.service_areas || []).map((area) => area.name).join(' · ') || '—');
  setText('storage-timezone', connection?.storage_timezone || '—');
  setText('display-timezone', campus?.timezone || '—');
}

async function requestJson(url, options) {
  const response = await fetch(`${LOCAL_API_ORIGIN}${url}`, options);
  if (response.status === 401) { window.location.href = '/html/admin/admin_login.html'; throw new Error('로컬 관리자 로그인 필요'); }
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.detail || payload.error || '요청에 실패했습니다.');
  return payload;
}

function renderConnection(connection) {
  const ready = connection?.state === 'READY';
  elements.connection.className = `state-chip ${ready ? 'ready' : 'error'}`;
  elements.connection.innerHTML = '<span></span>';
  elements.connection.append(document.createTextNode(ready ? ' LOCAL DB READY' : ' LOCAL DB ERROR'));
  elements.checkedAt.textContent = ready ? `최근 확인 ${formatDate(connection.checked_at)}` : '연결 실패';
}

function renderSchemaRows(rows) {
  elements.schemaBody.replaceChildren();
  const preferred = Object.keys(tableRoles);
  const rowMap = new Map(rows.map((row) => [row.table_name, row]));
  for (const tableName of preferred) {
    const row = rowMap.get(tableName);
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    const count = document.createElement('td');
    const role = document.createElement('td');
    const code = document.createElement('code');
    const link = document.createElement('a');
    link.className = 'table-detail-link';
    link.href = `/html/admin/local/local_table_detail.html?table=${encodeURIComponent(tableName)}`;
    code.textContent = tableName;
    link.append(code);
    name.append(link);
    count.textContent = String(row?.estimated_rows ?? 0);
    role.textContent = tableRoles[tableName];
    tr.append(name, count, role);
    elements.schemaBody.append(tr);
  }
}

function renderOverview(data) {
  renderConnection(data.connection);
  const inventory = data.inventory;
  setText('table-count', inventory.table_count);
  setText('node-count', data.counts.confirmedNodes);
  setText('edge-count', data.counts.confirmedEdges);
  setText('candidate-count', data.counts.candidates);
  setText('dynamic-count', data.counts.dynamicStates);
  setText('postgres-version', data.connection.postgres_version);
  setText('postgis-version', data.connection.postgis_version);
  setText('enum-count', inventory.enum_count);
  setText('function-count', inventory.function_count);
  setText('trigger-count', inventory.trigger_count);
  setText('audit-count', data.counts.auditEvents);
  renderCampusScope(data.campuses || [], data.connection);
  const schemaReady = Number(inventory.table_count) === 22 && Number(inventory.enum_count) === 13;
  const state = document.getElementById('schema-state');
  state.textContent = schemaReady ? 'SCHEMA MATCH' : 'SCHEMA DRIFT';
  state.className = `badge ${schemaReady ? 'safe' : 'warning'}`;
  renderSchemaRows(data.tableStats);
}

function statusClass(status) {
  if (status.includes('READY')) return 'ready';
  if (status === 'BLOCKED') return 'blocked';
  if (status === 'DEFERRED') return 'deferred';
  if (status.includes('AUDIT')) return 'audit';
  if (status.includes('CONTEXT')) return 'context';
  if (status.includes('AUTH')) return 'auth';
  if (status.includes('REWRITE')) return 'rewrite';
  return 'review';
}

function renderMigrationPlan() {
  if (!migrationPlan) return;
  const rows = migrationPlan[activePlan] || [];
  elements.migrationBody.replaceChildren();
  for (const item of rows) {
    const tr = document.createElement('tr');
    const source = document.createElement('td');
    const target = document.createElement('td');
    const status = document.createElement('td');
    const reason = document.createElement('td');
    const sourceCode = document.createElement('code');
    sourceCode.textContent = item.sourceTable;
    source.append(sourceCode);
    target.textContent = item.target;
    const badge = document.createElement('span');
    badge.className = `status-label ${statusClass(item.status)}`;
    badge.textContent = item.status.replaceAll('_', ' ');
    status.append(badge);
    reason.textContent = item.reason;
    tr.append(source, target, status, reason);
    elements.migrationBody.append(tr);
  }
  const ready = rows.filter((item) => item.status.includes('READY')).length;
  const blocked = rows.filter((item) => item.status === 'BLOCKED').length;
  setText('mapping-total', rows.length);
  setText('mapping-ready', ready);
  setText('mapping-blocked', blocked);
}

function renderValidationRuns(payload) {
  elements.validationBody.replaceChildren();
  const runs = payload.runs || [];
  elements.validationEmpty.hidden = runs.length > 0;
  elements.validationTable.hidden = runs.length === 0;
  for (const run of runs) {
    const tr = document.createElement('tr');
    const time = document.createElement('td');
    const status = document.createElement('td');
    const checks = document.createElement('td');
    const duration = document.createElement('td');
    time.textContent = formatDate(run.startedAt);
    const badge = document.createElement('span');
    badge.className = `status-label ${run.status === 'PASSED' ? 'ready' : 'blocked'}`;
    badge.textContent = run.status;
    status.append(badge);
    checks.textContent = `${run.checks} checks`;
    duration.textContent = `${run.durationMs} ms`;
    tr.append(time, status, checks, duration);
    elements.validationBody.append(tr);
  }
}

async function refreshAll({ quiet = false } = {}) {
  elements.refresh.disabled = true;
  try {
    const [overview, plan, runs] = await Promise.all([
      requestJson('/api/local/overview'),
      requestJson('/api/local/migration-plan'),
      requestJson('/api/local/validation-runs')
    ]);
    migrationPlan = plan;
    renderOverview(overview);
    renderMigrationPlan();
    renderValidationRuns(runs);
    if (!quiet) showToast('로컬 DB 상태를 새로고침했습니다.');
  } catch (error) {
    renderConnection({ state: 'ERROR' });
    showToast(error.message, true);
  } finally {
    elements.refresh.disabled = false;
  }
}

elements.refresh.addEventListener('click', () => refreshAll());
elements.run.addEventListener('click', async () => {
  elements.run.disabled = true;
  elements.run.textContent = '검증 실행 중…';
  try {
    const run = await requestJson('/api/local/validation/run', {
      method: 'POST',
      headers: { 'X-Local-Validation': 'true' }
    });
    showToast(`${run.checks}개 통합 검증이 통과했습니다.`);
    await refreshAll({ quiet: true });
  } catch (error) {
    showToast(`검증 실패: ${error.message}`, true);
    await refreshAll({ quiet: true });
  } finally {
    elements.run.disabled = false;
    elements.run.textContent = '통합 검증 실행';
  }
});

document.querySelectorAll('[data-plan]').forEach((button) => {
  button.addEventListener('click', () => {
    activePlan = button.dataset.plan;
    document.querySelectorAll('[data-plan]').forEach((item) => item.classList.toggle('active', item === button));
    renderMigrationPlan();
  });
});

document.querySelectorAll('.nav-item').forEach((link) => {
  link.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('active', item === link));
  });
});

refreshAll({ quiet: true });

const staticExportButton=document.getElementById('static-export-btn');
staticExportButton?.addEventListener('click',async()=>{
 if(!confirm('현재 승인된 지도·벡터만 정적 웹 ZIP으로 내보냅니다. 관리자 데이터와 실시간 상태는 포함하지 않습니다. 외부 배포는 수행하지 않습니다.'))return;
 staticExportButton.disabled=true;staticExportButton.textContent='정적 지도 생성 중…';
 try{const response=await fetch('/api/local/static-export',{headers:{'X-Local-Validation':'true'}});
  if(!response.ok){const info=await response.json();throw Error(info.error||'내보내기 실패');}
  const revision=response.headers.get('X-Campus-Release')||'local',url=URL.createObjectURL(await response.blob()),a=document.createElement('a');
  a.href=url;a.download='campus-static-'+revision.slice(0,12)+'.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);showToast('승인된 정적 지도 ZIP을 준비했습니다.');
 }catch(error){showToast(error.message,true);}finally{staticExportButton.disabled=false;staticExportButton.textContent='정적 웹 ZIP 내보내기';}
});
