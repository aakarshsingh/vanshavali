// Tap-a-card bottom sheet with lineage highlighting, subtle dimming of
// non-lineage cards, legible details, and touch-friendly actions when unlocked.

import { getState, setState } from './store.js';
import { toast } from './overlay.js';

let activePersonId = null;
let initialized = false;

function escapeCss(val) {
  const s = String(val);
  return (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
    ? CSS.escape(s)
    : s.replace(/([^\w-])/g, '\\$1');
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function isPendingId(personOrId) {
  if (typeof personOrId === 'string') return personOrId.startsWith('pending-');
  return Boolean(personOrId && (personOrId.__pendingCreate || String(personOrId.id || '').startsWith('pending-')));
}

function notify(msg) {
  if (typeof window !== 'undefined' && window.overlay?.toast) window.overlay.toast(msg);
  else toast(msg);
}

function formatLifeSpan(birth, death, deceased) {
  if (birth != null && death != null) return `${birth} – ${death}`;
  if (birth != null && deceased) return `b. ${birth} (deceased)`;
  if (birth != null) return `b. ${birth}`;
  if (death != null) return `d. ${death}`;
  return '';
}

export function getLineageIds(personId, relationships) {
  const parentOf = {};
  for (const r of (relationships || [])) parentOf[r.child_id] = r.parent_id;
  const ids = new Set();
  let cur = personId;
  while (cur && !ids.has(cur)) {
    ids.add(cur);
    cur = parentOf[cur];
  }
  return ids;
}

export function clearLineageHighlight() {
  const svg = document.getElementById('tree-svg');
  if (!svg) return;
  svg.classList.remove('has-lineage-focus');
  svg.querySelectorAll('.node.chain, .node.chain-selected').forEach((n) => {
    n.classList.remove('chain');
    n.classList.remove('chain-selected');
  });
}

export function highlightLineage(personId) {
  clearLineageHighlight();
  const svg = document.getElementById('tree-svg');
  if (!svg || !personId) return;
  const ids = getLineageIds(personId, getState().relationships);
  svg.classList.add('has-lineage-focus');
  for (const id of ids) {
    const node = svg.querySelector(`.node[data-id="${escapeCss(id)}"]`);
    if (node) node.classList.add('chain');
  }
  const selected = svg.querySelector(`.node[data-id="${escapeCss(personId)}"]`);
  if (selected) selected.classList.add('chain-selected');
}

export function closeBottomSheet() {
  const sheet = document.getElementById('person-sheet');
  const backdrop = document.getElementById('bottom-sheet-backdrop');
  if (sheet) {
    sheet.hidden = true;
    sheet.classList.remove('open');
    sheet.inert = true;
    sheet.setAttribute('inert', '');
  }
  if (backdrop) backdrop.hidden = true;
  activePersonId = null;
  clearLineageHighlight();
}

async function handleSheetDelete(personId, btnDel) {
  if (isPendingId(personId)) {
    notify('This person is waiting for admin approval and cannot be deleted yet.');
    return;
  }
  const mod = getState().moderation || {};
  const msg = (mod.enabled && !mod.admin)
    ? 'Submit a request to delete this person for admin approval?'
    : 'Delete this person? This cannot be undone.';
  if (typeof confirm === 'function' && !confirm(msg)) return;

  btnDel.disabled = true;
  try {
    const result = await window.mutate.deletePerson(personId);
    closeBottomSheet();
    if (result && !result.pending && !result.noop) {
      setState({ persons: result.persons, relationships: result.relationships });
    }
  } catch (err) {
    notify((err && err.message) || 'Delete failed.');
  } finally {
    btnDel.disabled = false;
  }
}

function buildNavPill(person, lang) {
  const label = lang === 'hi' ? (person.name_hi || person.name_en) : (person.name_en || person.name_hi);
  const btn = el('button', 'sheet-pill', label || '(unnamed)');
  btn.type = 'button';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (typeof window.focusOnPerson === 'function') window.focusOnPerson(person.id);
    openBottomSheet(person.id);
  });
  return btn;
}

export function openBottomSheet(personId) {
  const sheet = document.getElementById('person-sheet');
  if (!sheet) return;
  const st = getState();
  const persons = st.persons || [];
  const relationships = st.relationships || [];
  const person = persons.find((p) => p.id === personId);
  if (!person) return;

  activePersonId = personId;
  const lang = st.lang || 'en';
  const personMap = Object.fromEntries(persons.map((p) => [p.id, p]));
  const parentRel = relationships.find((r) => r.child_id === personId);
  const parent = parentRel ? personMap[parentRel.parent_id] : null;
  const children = relationships
    .filter((r) => r.parent_id === personId)
    .map((r) => personMap[r.child_id])
    .filter(Boolean);
  // Same order as the tree. compareSiblings is a page global from tree-layout.js.
  if (window.compareSiblings) children.sort(window.compareSiblings);

  sheet.textContent = '';

  const handle = el('div', 'sheet-handle');
  handle.setAttribute('aria-hidden', 'true');

  const header = el('div', 'sheet-header');
  const titleWrap = el('div', 'sheet-title-wrap');
  const primaryName = lang === 'hi' ? (person.name_hi || person.name_en) : (person.name_en || person.name_hi);
  const secondaryName = lang === 'hi' ? person.name_en : person.name_hi;
  const titleEl = el('h2', lang === 'hi' ? 'sheet-name devanagari' : 'sheet-name', primaryName || '(unnamed)');
  titleEl.id = 'sheet-title';
  titleWrap.appendChild(titleEl);
  if (secondaryName && secondaryName !== primaryName) {
    titleWrap.appendChild(el('div', lang === 'hi' ? 'sheet-subname' : 'sheet-subname devanagari', secondaryName));
  }
  const years = formatLifeSpan(person.birth_year, person.death_year, person.deceased);
  if (years) titleWrap.appendChild(el('div', 'sheet-years', years));
  if (person.__pending) titleWrap.appendChild(el('span', 'sheet-pending-badge', 'Pending admin approval'));

  const closeBtn = el('button', 'icon-btn sheet-close', '×');
  closeBtn.type = 'button';
  closeBtn.id = 'sheet-close';
  closeBtn.setAttribute('aria-label', 'Close details');
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeBottomSheet();
  });
  header.append(titleWrap, closeBtn);

  const body = el('div', 'sheet-body');

  if (person.spouse_en || person.spouse_hi) {
    const row = el('div', 'sheet-row');
    row.appendChild(el('span', 'sheet-label', 'Spouse'));
    const spouseWrap = el('div', 'sheet-value');
    const spPrimary = lang === 'hi' ? (person.spouse_hi || person.spouse_en) : (person.spouse_en || person.spouse_hi);
    const spSecondary = lang === 'hi' ? person.spouse_en : person.spouse_hi;
    spouseWrap.appendChild(el('div', lang === 'hi' ? 'sheet-spouse-name devanagari' : 'sheet-spouse-name', spPrimary));
    if (spSecondary && spSecondary !== spPrimary) {
      spouseWrap.appendChild(el('div', lang === 'hi' ? 'sheet-subname' : 'sheet-subname devanagari', spSecondary));
    }
    const spYears = formatLifeSpan(person.spouse_birth_year, person.spouse_death_year, person.spouse_deceased);
    if (spYears) spouseWrap.appendChild(el('div', 'sheet-years', spYears));
    row.appendChild(spouseWrap);
    body.appendChild(row);
  }

  if (parent) {
    const row = el('div', 'sheet-row');
    row.appendChild(el('span', 'sheet-label', 'Parent'));
    const pills = el('div', 'sheet-pills');
    pills.appendChild(buildNavPill(parent, lang));
    row.appendChild(pills);
    body.appendChild(row);
  }

  if (children.length > 0) {
    const row = el('div', 'sheet-row');
    row.appendChild(el('span', 'sheet-label', `Children (${children.length})`));
    const pills = el('div', 'sheet-pills');
    for (const child of children) pills.appendChild(buildNavPill(child, lang));
    row.appendChild(pills);
    body.appendChild(row);
  }

  sheet.append(handle, header, body);

  if (!st.locked) {
    const actions = el('div', 'sheet-actions');
    const btnEdit = el('button', 'btn-primary sheet-action-btn', 'Edit');
    btnEdit.type = 'button';
    btnEdit.id = 'sheet-btn-edit';
    btnEdit.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetId = activePersonId;
      closeBottomSheet();
      if (typeof window.openEdit === 'function') window.openEdit(targetId);
    });

    const btnAddChild = el('button', 'btn-secondary sheet-action-btn', 'Add Child');
    btnAddChild.type = 'button';
    btnAddChild.id = 'sheet-btn-add-child';
    btnAddChild.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetId = activePersonId;
      closeBottomSheet();
      if (typeof window.openNew === 'function') window.openNew(targetId);
    });

    const btnDelete = el('button', 'btn-danger sheet-action-btn', 'Delete');
    btnDelete.type = 'button';
    btnDelete.id = 'sheet-btn-delete';
    btnDelete.addEventListener('click', (e) => {
      e.stopPropagation();
      handleSheetDelete(personId, btnDelete);
    });

    actions.append(btnEdit, btnAddChild, btnDelete);
    sheet.appendChild(actions);
  }

  const backdrop = document.getElementById('bottom-sheet-backdrop');
  if (backdrop) backdrop.hidden = false;
  sheet.inert = false;
  sheet.removeAttribute('inert');
  sheet.hidden = false;
  sheet.classList.add('open');
  highlightLineage(personId);
}

export function initBottomSheet() {
  if (initialized) return;
  initialized = true;

  const backdrop = document.getElementById('bottom-sheet-backdrop');
  backdrop && backdrop.addEventListener('click', closeBottomSheet);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activePersonId) closeBottomSheet();
  });
}

if (typeof window !== 'undefined') {
  Object.assign(window, { openBottomSheet, closeBottomSheet, highlightLineage, clearLineageHighlight });
}
