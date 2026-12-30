// Public, read-only version history. Lists applied + reverted changes
// (anonymized — no admin identity, no revert controls) from
// /api/v/:slug/changes/applied in a toggleable side panel docked below toolbar.
// Uses DOM builders (createElement + textContent) exclusively — zero innerHTML.
// Exposed as window.historyPanel — never `window.history` (browser built-in).

const HISTORY_FIELD_LABELS = {
  en: {
    name_en: 'Name', name_hi: 'Name (Hindi)', birth_year: 'Birth year',
    death_year: 'Death year', deceased: 'Status',
    spouse_en: 'Spouse', spouse_hi: 'Spouse (Hindi)',
    spouse_birth_year: 'Spouse birth year', spouse_death_year: 'Spouse death year',
    spouse_deceased: 'Spouse status', spouse_gender: 'Spouse gender',
    gender: 'Gender', notes: 'Notes', sequence: 'Sequence',
    title_en: 'Title', title_hi: 'Title (Hindi)',
    focal_person_id: 'Focal person', ancestor_strip_enabled: 'Ancestor strip',
    ancestor_era_caption: 'Ancestor era caption',
  },
  hi: {
    name_en: 'नाम (अंग्रेज़ी)', name_hi: 'नाम (हिन्दी)', birth_year: 'जन्म वर्ष',
    death_year: 'मृत्यु वर्ष', deceased: 'स्थिति',
    spouse_en: 'जीवनसाथी (अंग्रेज़ी)', spouse_hi: 'जीवनसाथी (हिन्दी)',
    spouse_birth_year: 'जीवनसाथी जन्म वर्ष', spouse_death_year: 'जीवनसाथी मृत्यु वर्ष',
    spouse_deceased: 'जीवनसाथी स्थिति', spouse_gender: 'जीवनसाथी लिंग',
    gender: 'लिंग', notes: 'टिप्पणी', sequence: 'क्रम',
    title_en: 'शीर्षक (अंग्रेज़ी)', title_hi: 'शीर्षक (हिन्दी)',
    focal_person_id: 'मुख्य व्यक्ति', ancestor_strip_enabled: 'पूर्वज पट्टी',
    ancestor_era_caption: 'पूर्वज काल शीर्षक',
  },
};

const HISTORY_COPY = {
  en: {
    heading: 'Version History', close: 'Close', loading: 'Loading…',
    empty: 'No changes recorded yet.', error: 'Could not load history.',
    reverted: 'reverted', added_person: 'Added person', removed_person: 'Removed person',
    edited_person: 'Edited person', added_link: 'Added a family link',
    removed_link: 'Removed a family link', updated_title: 'Updated tree details',
    updated_lineage: 'Updated ancestor lineage', updated_settings: 'Updated settings',
    updated_entry: 'Updated record', male: 'Male', female: 'Female', other: 'Other',
    living: 'Living', deceased: 'Deceased', yes: 'Yes', no: 'No',
  },
  hi: {
    heading: 'संशोधन इतिहास', close: 'बंद करें', loading: 'लोड हो रहा है…',
    empty: 'अभी तक कोई बदलाव दर्ज नहीं है।', error: 'इतिहास लोड नहीं हो सका।',
    reverted: 'पूर्ववत', added_person: 'व्यक्ति जोड़ा गया', removed_person: 'व्यक्ति हटाया गया',
    edited_person: 'व्यक्ति संपादित', added_link: 'पारिवारिक संबंध जोड़ा गया',
    removed_link: 'पारिवारिक संबंध हटाया गया', updated_title: 'वृक्ष विवरण अपडेट किया गया',
    updated_lineage: 'पूर्वज श्रृंखला अपडेट की गई', updated_settings: 'सेटिंग्स अपडेट की गईं',
    updated_entry: 'रिकॉर्ड अपडेट किया गया', male: 'पुरुष', female: 'महिला', other: 'अन्य',
    living: 'जीवित', deceased: 'दिवंगत', yes: 'हाँ', no: 'नहीं',
  },
};

const HISTORY_SKIP_FIELDS = new Set([
  'x_pos', 'y_pos', 'id', 'tree_id', 'updated_at', 'created_at',
]);

let _hLastEntries = null;

function _hLang() {
  return (window.__state && window.__state.lang) === 'hi' ? 'hi' : 'en';
}

function _hCopy(key) {
  const lang = _hLang();
  return (HISTORY_COPY[lang] && HISTORY_COPY[lang][key]) || HISTORY_COPY.en[key] || key;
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

function _hFormatVal(field, v) {
  if (v === null || v === undefined || v === '') return '—';
  if (field === 'gender' || field === 'spouse_gender') {
    const code = String(v).trim().toLowerCase();
    if (code === 'm' || code === 'male') return _hCopy('male');
    if (code === 'f' || code === 'female') return _hCopy('female');
    if (code === 'other') return _hCopy('other');
  }
  if (field === 'deceased' || field === 'spouse_deceased') {
    if (v === true || v === 'true') return _hCopy('deceased');
    if (v === false || v === 'false') return _hCopy('living');
  }
  if (v === true) return _hCopy('yes');
  if (v === false) return _hCopy('no');
  return String(v);
}

function _hEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function _hVisibleChanges(changed) {
  if (!changed || typeof changed !== 'object') return [];
  const labels = HISTORY_FIELD_LABELS[_hLang()] || HISTORY_FIELD_LABELS.en;
  const rows = [];
  for (const k of Object.keys(changed)) {
    if (HISTORY_SKIP_FIELDS.has(k)) continue;
    const pair = changed[k] || {};
    const fromVal = _hFormatVal(k, pair.from);
    const toVal = _hFormatVal(k, pair.to);
    if (fromVal === toVal) continue;
    rows.push({
      label: labels[k] || HISTORY_FIELD_LABELS.en[k] || k.replace(/_/g, ' '),
      from: fromVal,
      to: toVal,
    });
  }
  return rows;
}

function _hDescribe(entry) {
  const { op_type, entity } = entry || {};
  const s = (entry && entry.summary) || {};
  const isUpdate = s.type === 'update' || op_type === 'update';
  if (entity === 'person') {
    if (s.type === 'create' || op_type === 'create') {
      const p = (s.after && s.after.person) || s.after || {};
      return { action: _hCopy('added_person'), textDetail: _hPersonName(p), changes: [], isUpdate: false };
    }
    if (s.type === 'delete' || op_type === 'delete') {
      const p = (s.before && s.before.person) || s.before || {};
      return { action: _hCopy('removed_person'), textDetail: _hPersonName(p), changes: [], isUpdate: false };
    }
    const who = s.identity ? _hPersonName(s.identity) : '';
    return {
      action: who ? `${_hCopy('edited_person')}: ${who}` : _hCopy('edited_person'),
      textDetail: '',
      changes: _hVisibleChanges(s.changed),
      isUpdate: true,
    };
  }
  if (entity === 'relationship') {
    if (s.type === 'delete' || op_type === 'delete') {
      return { action: _hCopy('removed_link'), textDetail: '', changes: [], isUpdate: false };
    }
    return { action: _hCopy('added_link'), textDetail: '', changes: [], isUpdate: false };
  }
  if (entity === 'tree') {
    return { action: _hCopy('updated_title'), textDetail: '', changes: _hVisibleChanges(s.changed), isUpdate: true };
  }
  if (entity === 'lineage') {
    return { action: _hCopy('updated_lineage'), textDetail: '', changes: _hVisibleChanges(s.changed), isUpdate: false };
  }
  if (entity === 'settings') {
    return { action: _hCopy('updated_settings'), textDetail: '', changes: _hVisibleChanges(s.changed), isUpdate };
  }
  return { action: _hCopy('updated_entry'), textDetail: '', changes: _hVisibleChanges(s.changed), isUpdate };
}

function _hSetStatus(listEl, msg) {
  listEl.textContent = '';
  listEl.appendChild(_hEl('div', 'h-empty', msg));
}

function _hRender(listEl, entries) {
  listEl.textContent = '';
  if (!Array.isArray(entries) || entries.length === 0) {
    _hSetStatus(listEl, _hCopy('empty'));
    return;
  }
  let rendered = 0;
  for (const e of entries) {
    const desc = _hDescribe(e);
    // Filter out update rows whose fields were all redacted or skipped.
    if (desc.isUpdate && desc.changes.length === 0 && !desc.textDetail) continue;

    const reverted = e.status === 'reverted';
    const item = _hEl('div', reverted ? 'h-item h-reverted' : 'h-item');

    const row = _hEl('div', 'h-row');
    row.appendChild(_hEl('span', 'h-action', desc.action));
    if (reverted) row.appendChild(_hEl('span', 'h-badge', _hCopy('reverted')));
    item.appendChild(row);

    const detail = _hEl('div', 'h-detail');
    let hasDetail = false;
    if (desc.textDetail) {
      detail.textContent = desc.textDetail;
      hasDetail = true;
    } else if (desc.changes.length > 0) {
      for (const ch of desc.changes) {
        const diffRow = _hEl('div', 'h-diff');
        diffRow.appendChild(_hEl('span', 'h-field', ch.label));
        diffRow.appendChild(_hEl('span', '', ' '));
        diffRow.appendChild(_hEl('span', 'h-from', ch.from));
        diffRow.appendChild(_hEl('span', '', ' → '));
        diffRow.appendChild(_hEl('span', 'h-to', ch.to));
        detail.appendChild(diffRow);
      }
      hasDetail = true;
    }
    if (hasDetail) item.appendChild(detail);

    item.appendChild(_hEl('div', 'h-when', _hDate(e.resolved_at)));
    listEl.appendChild(item);
    rendered += 1;
  }
  if (rendered === 0) _hSetStatus(listEl, _hCopy('empty'));
}

function _hBuildPanel() {
  let panel = document.getElementById('history-panel');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'history-panel';
    const host = document.querySelector('main') || document.body;
    host.appendChild(panel);
  }
  panel.textContent = '';

  const head = _hEl('div', 'h-head');
  head.appendChild(_hEl('h2', '', _hCopy('heading')));

  const closeBtn = _hEl('button', 'icon-btn', '×');
  closeBtn.type = 'button';
  closeBtn.id = 'h-close';
  closeBtn.setAttribute('title', _hCopy('close'));
  closeBtn.setAttribute('aria-label', _hCopy('close'));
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
  panel.inert = false;
  panel.removeAttribute('inert');
  const listEl = panel.querySelector('#h-list');
  _hSetStatus(listEl, _hCopy('loading'));
  try {
    const entries = await api.appliedChanges();
    _hLastEntries = entries;
    _hRender(listEl, entries);
  } catch (err) {
    console.warn('History load failed:', err.message);
    _hLastEntries = null;
    _hSetStatus(listEl, _hCopy('error'));
  }
}

function closeHistory() {
  const panel = document.getElementById('history-panel');
  if (!panel) return;
  panel.hidden = true;
  panel.inert = true;
  panel.setAttribute('inert', '');
}

function toggleHistory() {
  const panel = document.getElementById('history-panel');
  if (panel && !panel.hidden) closeHistory();
  else openHistory();
}

function refreshLang() {
  const panel = document.getElementById('history-panel');
  if (!panel || panel.hidden) return;
  _hBuildPanel();
  const listEl = panel.querySelector('#h-list');
  if (_hLastEntries) _hRender(listEl, _hLastEntries);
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

window.historyPanel = { open: openHistory, close: closeHistory, toggle: toggleHistory, refreshLang };
