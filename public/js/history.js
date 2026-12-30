// Public, read-only version history. Lists applied + reverted changes
// (anonymized — no admin identity, no revert controls) from
// /api/v/:slug/changes/applied in a toggleable side panel.
// Uses DOM builders (createElement + textContent) exclusively — zero innerHTML.
// Exposed as window.historyPanel — never `window.history` (browser built-in).

const HISTORY_FIELD_LABELS = {
  name_en: 'Name', name_hi: 'Name (Hindi)', birth_year: 'Birth year',
  death_year: 'Death year', deceased: 'Deceased',
  spouse_en: 'Spouse', spouse_hi: 'Spouse (Hindi)',
  spouse_birth_year: 'Spouse birth year', spouse_death_year: 'Spouse death year',
  spouse_deceased: 'Spouse deceased', spouse_gender: 'Spouse gender',
  gender: 'Gender', notes: 'Notes', sequence: 'Sequence',
  title_en: 'Title', title_hi: 'Title (Hindi)',
};

const HISTORY_SKIP_FIELDS = new Set([
  'x_pos', 'y_pos', 'id', 'tree_id', 'updated_at', 'created_at',
]);

function _hLang() {
  return (window.__state && window.__state.lang) === 'hi' ? 'hi' : 'en';
}

function _hPersonName(person) {
  if (!person) return '(unnamed)';
  const name = _hLang() === 'hi'
    ? (person.name_hi || person.name_en)
    : (person.name_en || person.name_hi);
  return name || '(unnamed)';
}

function _hDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

function _hVal(v) {
  if (v === null || v === undefined || v === '') return '—';
  if (v === true) return 'yes';
  if (v === false) return 'no';
  return String(v);
}

function _hEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function _hAppendChangedRows(container, changed) {
  if (!changed || typeof changed !== 'object') return false;
  let count = 0;
  for (const k of Object.keys(changed)) {
    if (HISTORY_SKIP_FIELDS.has(k)) continue;
    const label = HISTORY_FIELD_LABELS[k] || k;
    const { from, to } = changed[k] || {};
    const row = _hEl('div', 'h-diff');
    row.appendChild(_hEl('span', 'h-field', label));
    row.appendChild(_hEl('span', '', ' '));
    row.appendChild(_hEl('span', 'h-from', _hVal(from)));
    row.appendChild(_hEl('span', '', ' → '));
    row.appendChild(_hEl('span', 'h-to', _hVal(to)));
    container.appendChild(row);
    count += 1;
  }
  return count > 0;
}

function _hDescribe(entry) {
  const { op_type, entity } = entry || {};
  const s = (entry && entry.summary) || {};
  if (entity === 'person') {
    if (s.type === 'create') {
      const p = (s.after && s.after.person) || s.after || {};
      return { action: 'Added person', textDetail: _hPersonName(p), changed: null };
    }
    if (s.type === 'delete') {
      const p = (s.before && s.before.person) || s.before || {};
      return { action: 'Removed person', textDetail: _hPersonName(p), changed: null };
    }
    const who = s.identity ? _hPersonName(s.identity) : '';
    return { action: who ? `Edited person: ${who}` : 'Edited person', textDetail: '', changed: s.changed || null };
  }
  if (entity === 'relationship') {
    if (s.type === 'delete') return { action: 'Removed a family link', textDetail: '', changed: null };
    return { action: 'Added a family link', textDetail: '', changed: null };
  }
  if (entity === 'tree') {
    return { action: 'Updated the title', textDetail: '', changed: s.changed || null };
  }
  return { action: `${op_type || ''} ${entity || ''}`.trim(), textDetail: '', changed: null };
}

function _hSetStatus(listEl, msg) {
  listEl.textContent = '';
  listEl.appendChild(_hEl('div', 'h-empty', msg));
}

function _hRender(listEl, entries) {
  listEl.textContent = '';
  if (!Array.isArray(entries) || entries.length === 0) {
    _hSetStatus(listEl, 'No changes recorded yet.');
    return;
  }
  for (const e of entries) {
    const { action, textDetail, changed } = _hDescribe(e);
    const reverted = e.status === 'reverted';
    const item = _hEl('div', reverted ? 'h-item h-reverted' : 'h-item');

    const row = _hEl('div', 'h-row');
    row.appendChild(_hEl('span', 'h-action', action));
    if (reverted) row.appendChild(_hEl('span', 'h-badge', 'reverted'));
    item.appendChild(row);

    const detail = _hEl('div', 'h-detail');
    let hasDetail = false;
    if (textDetail) {
      detail.textContent = textDetail;
      hasDetail = true;
    } else if (changed) {
      hasDetail = _hAppendChangedRows(detail, changed);
    }
    if (hasDetail) item.appendChild(detail);

    item.appendChild(_hEl('div', 'h-when', _hDate(e.resolved_at)));
    listEl.appendChild(item);
  }
}

function _hBuildPanel() {
  let panel = document.getElementById('history-panel');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'history-panel';
    document.body.appendChild(panel);
  }
  panel.textContent = '';

  const head = _hEl('div', 'h-head');
  head.appendChild(_hEl('h2', '', 'Version History'));

  const closeBtn = _hEl('button', 'icon-btn', '×');
  closeBtn.type = 'button';
  closeBtn.id = 'h-close';
  closeBtn.setAttribute('title', 'Close');
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.addEventListener('click', closeHistory);
  head.appendChild(closeBtn);

  const list = _hEl('div', 'h-list');
  list.id = 'h-list';
  list.setAttribute('aria-live', 'polite');

  panel.appendChild(head);
  panel.appendChild(list);
  return panel;
}

async function openHistory() {
  const panel = _hBuildPanel();
  panel.hidden = false;
  const listEl = panel.querySelector('#h-list');
  _hSetStatus(listEl, 'Loading…');
  try {
    const entries = await api.appliedChanges();
    _hRender(listEl, entries);
  } catch (err) {
    console.warn('History load failed:', err.message);
    _hSetStatus(listEl, 'Could not load history.');
  }
}

function closeHistory() {
  const panel = document.getElementById('history-panel');
  if (panel) panel.hidden = true;
}

function toggleHistory() {
  const panel = document.getElementById('history-panel');
  if (panel && !panel.hidden) closeHistory();
  else openHistory();
}

function _hInit() {
  const btn = document.getElementById('btn-history');
  if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); toggleHistory(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeHistory(); });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _hInit);
} else {
  _hInit();
}

window.historyPanel = { open: openHistory, close: closeHistory, toggle: toggleHistory };
