const params = new URLSearchParams(window.location.search);
const selectedTable = params.get('table') || 'campuses';
const pageSize = 50;
const LOCAL_API_ORIGIN = '';
let offset = Math.max(Number(params.get('offset')) || 0, 0);
let currentPayload = null;

const elements = {
  nav: document.getElementById('table-nav'),
  title: document.getElementById('table-title'),
  description: document.getElementById('table-description'),
  domain: document.getElementById('table-domain'),
  state: document.getElementById('table-state'),
  breadcrumb: document.getElementById('breadcrumb-table'),
  rowCount: document.getElementById('row-count'),
  columnCount: document.getElementById('column-count'),
  rowHead: document.getElementById('row-table-head'),
  rowBody: document.getElementById('row-table-body'),
  rowWrap: document.getElementById('row-table-wrap'),
  rowEmpty: document.getElementById('row-empty'),
  columnBody: document.getElementById('column-table-body'),
  pageLabel: document.getElementById('page-label'),
  prev: document.getElementById('prev-btn'),
  next: document.getElementById('next-btn'),
  reload: document.getElementById('reload-btn'),
  inspectorEmpty: document.getElementById('inspector-empty'),
  recordFields: document.getElementById('record-fields'),
  toast: document.getElementById('toast')
};

function showToast(message, error = false) {
  elements.toast.textContent = message;
  elements.toast.className = `toast show${error ? ' error' : ''}`;
  window.setTimeout(() => { elements.toast.className = 'toast'; }, 2800);
}

async function requestJson(url) {
  const response = await fetch(`${LOCAL_API_ORIGIN}${url}`);
  if (response.status === 401) { window.location.href = '/html/admin/admin_login.html'; throw new Error('로컬 관리자 로그인 필요'); }
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || '테이블을 불러오지 못했습니다.');
  return payload;
}

function formatValue(value, column) {
  if (value === null || value === undefined) return 'NULL';
  if (column?.data_type === 'timestamp with time zone') {
    return new Intl.DateTimeFormat('ko-KR', {
      dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Seoul'
    }).format(new Date(value));
  }
  if (typeof value === 'object') return JSON.stringify(value, null, 2);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

function stateClass(state) {
  if (['ACTIVE', 'SEEDED', 'READY'].includes(state)) return 'safe';
  if (['DEFERRED', 'WAITING_DATA'].includes(state)) return 'warning';
  if (['PROTECTED', 'APPEND_ONLY'].includes(state)) return 'danger';
  return 'neutral';
}

function renderNavigation(tables) {
  elements.nav.replaceChildren();
  for (const table of tables) {
    const link = document.createElement('a');
    link.href = `/html/admin/local/local_table_detail.html?table=${encodeURIComponent(table.name)}`;
    link.classList.toggle('active', table.name === selectedTable);
    const name = document.createElement('span');
    const domain = document.createElement('small');
    name.textContent = table.name;
    domain.textContent = table.domain;
    link.append(name, domain);
    elements.nav.append(link);
  }
}

function renderColumns(columns) {
  elements.columnBody.replaceChildren();
  for (const column of columns) {
    const row = document.createElement('tr');
    const nameCell = document.createElement('td');
    const typeCell = document.createElement('td');
    const nullCell = document.createElement('td');
    const defaultCell = document.createElement('td');
    const code = document.createElement('code');
    code.textContent = column.column_name;
    nameCell.append(code);
    typeCell.textContent = column.geometry ? 'geometry · GeoJSON 표시' : column.data_type;
    nullCell.textContent = column.is_nullable === 'YES' ? '허용' : '필수';
    defaultCell.textContent = column.protected ? '보호 필드 · 값 마스킹' : (column.column_default || '—');
    if (column.protected) defaultCell.className = 'schema-protected';
    row.append(nameCell, typeCell, nullCell, defaultCell);
    elements.columnBody.append(row);
  }
}

function preferredColumns(columns) {
  const priority = ['id', 'code', 'name', 'status', 'kind', 'scope', 'timezone', 'is_active', 'created_at'];
  return [...columns].sort((a, b) => {
    const aIndex = priority.indexOf(a.column_name);
    const bIndex = priority.indexOf(b.column_name);
    return (aIndex === -1 ? 999 : aIndex) - (bIndex === -1 ? 999 : bIndex) || a.ordinal_position - b.ordinal_position;
  }).slice(0, 7);
}

function renderInspector(row) {
  elements.inspectorEmpty.hidden = true;
  elements.recordFields.hidden = false;
  elements.recordFields.replaceChildren();
  for (const column of currentPayload.columns) {
    const field = document.createElement('div');
    const key = document.createElement('dt');
    const value = document.createElement('dd');
    key.textContent = column.column_name;
    value.textContent = formatValue(row[column.column_name], column);
    if (column.protected) value.className = 'protected-value';
    field.append(key, value);
    elements.recordFields.append(field);
  }
}

function renderRows(payload) {
  const visibleColumns = preferredColumns(payload.columns);
  elements.rowHead.replaceChildren();
  elements.rowBody.replaceChildren();
  for (const column of visibleColumns) {
    const header = document.createElement('th');
    header.textContent = column.column_name;
    elements.rowHead.append(header);
  }

  const empty = payload.rows.length === 0;
  elements.rowEmpty.hidden = !empty;
  elements.rowWrap.hidden = empty;
  payload.rows.forEach((record, index) => {
    const row = document.createElement('tr');
    row.tabIndex = 0;
    for (const column of visibleColumns) {
      const cell = document.createElement('td');
      const value = record[column.column_name];
      cell.textContent = formatValue(value, column).replaceAll('\n', ' ');
      cell.title = cell.textContent;
      if (value === null || value === undefined) cell.className = 'null-value';
      row.append(cell);
    }
    const select = () => {
      elements.rowBody.querySelectorAll('tr').forEach((item) => item.classList.toggle('selected', item === row));
      renderInspector(record);
    };
    row.addEventListener('click', select);
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') select();
    });
    elements.rowBody.append(row);
    if (index === 0) select();
  });
}

function renderPayload(payload) {
  currentPayload = payload;
  document.title = `CAMPUS FLOW | ${payload.table.name}`;
  elements.title.textContent = payload.table.name;
  elements.description.textContent = payload.table.description;
  elements.domain.textContent = `${payload.table.domain} TABLE`;
  elements.breadcrumb.textContent = payload.table.name;
  elements.state.textContent = payload.table.state.replaceAll('_', ' ');
  elements.state.className = `badge ${stateClass(payload.table.state)}`;
  elements.rowCount.textContent = payload.pagination.total.toLocaleString('ko-KR');
  elements.columnCount.textContent = payload.columns.length.toLocaleString('ko-KR');
  const start = payload.pagination.total === 0 ? 0 : payload.pagination.offset + 1;
  const end = Math.min(payload.pagination.offset + payload.pagination.limit, payload.pagination.total);
  elements.pageLabel.textContent = `${start}–${end} / ${payload.pagination.total}`;
  elements.prev.disabled = payload.pagination.offset === 0;
  elements.next.disabled = end >= payload.pagination.total;
  renderColumns(payload.columns);
  renderRows(payload);
}

async function loadPage() {
  elements.reload.disabled = true;
  try {
    const [catalog, payload] = await Promise.all([
      requestJson('/api/local/tables'),
      requestJson(`/api/local/tables/${encodeURIComponent(selectedTable)}?limit=${pageSize}&offset=${offset}`)
    ]);
    renderNavigation(catalog.tables);
    renderPayload(payload);
  } catch (error) {
    elements.title.textContent = '테이블을 열 수 없습니다';
    elements.description.textContent = error.message;
    elements.state.textContent = 'BLOCKED';
    elements.state.className = 'badge danger';
    showToast(error.message, true);
  } finally {
    elements.reload.disabled = false;
  }
}

function movePage(nextOffset) {
  offset = Math.max(nextOffset, 0);
  const url = new URL(window.location.href);
  url.searchParams.set('offset', String(offset));
  window.history.replaceState({}, '', url);
  loadPage();
}

elements.reload.addEventListener('click', () => loadPage());
elements.prev.addEventListener('click', () => movePage(offset - pageSize));
elements.next.addEventListener('click', () => movePage(offset + pageSize));

loadPage();
