// Person add/edit sidebar.
// Uses non-destructive CSS/attribute toggling (hidden + disabled) for
// .admin-only and .year-tier groups so mid-session unlock works without reload.

import { getState, setState } from './store.js';
import { attachTransliterate, DEMO_UNAVAILABLE_MSG } from './transliterate.js';
import { toast } from './overlay.js';

let sidebarMode = 'new';
let sidebarPersonId = null;
let sidebarOrigParentId = null;

function cssEscape(value) {
  const s = String(value);
  return (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
    ? CSS.escape(s)
    : s.replace(/([^\w-])/g, '\\$1');
}

function notify(msg) {
  if (typeof window !== 'undefined' && window.overlay?.toast) window.overlay.toast(msg);
  else toast(msg);
}

function isPendingCreate(v) {
  if (typeof v === 'string') return v.startsWith('pending-');
  return Boolean(v && (v.__pendingCreate || String(v.id || '').startsWith('pending-')));
}

const isQueuedMode = (mod) => { const m = mod || getState().moderation || {}; return Boolean(m.enabled && !m.admin); };
const findParentId = (id) => ((getState().relationships || []).find((r) => r.child_id === id) || {}).parent_id || '';

function descendantsOf(personId) {
  const childrenOf = {};
  for (const r of (getState().relationships || [])) (childrenOf[r.parent_id] = childrenOf[r.parent_id] || []).push(r.child_id);
  const set = new Set();
  (function walk(id) { for (const c of (childrenOf[id] || [])) if (!set.has(c)) { set.add(c); walk(c); } })(personId);
  return set;
}

function getSidebarEls(docOverride) {
  const d = docOverride || (typeof document !== 'undefined' ? document : null);
  const byId = (id) => (d && typeof d.getElementById === 'function' ? d.getElementById(id) : null);
  return {
    sidebar: byId('sidebar'), title: byId('sidebar-title'), form: byId('person-form'),
    nameEn: byId('f-name-en'), nameHi: byId('f-name-hi'),
    birth: byId('f-birth'), death: byId('f-death'), seq: byId('f-seq'),
    living: byId('f-living'), deathField: byId('death-field'),
    spouseEn: byId('f-spouse-en'), spouseHi: byId('f-spouse-hi'),
    spouseBirth: byId('f-spouse-birth'), spouseDeath: byId('f-spouse-death'),
    spouseLiving: byId('f-spouse-living'), spouseDeathField: byId('spouse-death-field'),
    notes: byId('f-notes'), married: byId('f-married'), spouseFields: byId('spouse-fields'),
    parent: byId('f-parent'), parentGroup: byId('parent-group'),
    btnSave: byId('btn-save'), btnDelete: byId('btn-delete'),
    btnClose: byId('sidebar-close'), error: byId('form-error'),
  };
}

function syncYearFieldAccess(els, mod, { mode, person } = {}) {
  if (mod.admin) return;
  const allowDeceased = Boolean(mod.showYearsDeceased);
  const allowLivingBirth = Boolean(mod.showBirthYearLiving);
  if (!allowDeceased && !allowLivingBirth) return;

  const isEdit = mode === 'edit' && Boolean(person);
  const pDec = isEdit ? Boolean(person.deceased || person.death_year != null) : Boolean(els.living && !els.living.checked);
  const sDec = isEdit ? Boolean(person.spouse_deceased || person.spouse_death_year != null) : Boolean(els.spouseLiving && !els.spouseLiving.checked);

  if (els.living) els.living.disabled = isEdit || !allowDeceased;
  if (els.spouseLiving) els.spouseLiving.disabled = isEdit || !allowDeceased;
  if (els.birth) els.birth.disabled = pDec ? !allowDeceased : !allowLivingBirth;
  if (els.death) els.death.disabled = !pDec || !allowDeceased;
  if (els.spouseBirth) els.spouseBirth.disabled = sDec ? !allowDeceased : !allowLivingBirth;
  if (els.spouseDeath) els.spouseDeath.disabled = !sDec || !allowDeceased;
}

// Non-destructive two-tier visibility toggle: hides and disables restricted
// .admin-only / .year-tier groups without DOM removal so mid-session unlock works.
export function applyAdminTier(moderationOverride, docOverride, context = {}) {
  const mod = moderationOverride || getState().moderation || {};
  const doc = docOverride || (typeof document !== 'undefined' ? document : null);
  if (!doc) return;

  const isAdmin = Boolean(mod.admin);
  const showYearTier = Boolean(isAdmin || mod.showYearsDeceased || mod.showBirthYearLiving);

  doc.querySelectorAll('#person-form .admin-only').forEach((group) => {
    const isYearGroup = group.classList && group.classList.contains('year-tier');
    const visible = isYearGroup ? showYearTier : isAdmin;
    group.hidden = !visible;
    group.setAttribute('aria-hidden', String(!visible));
    group.querySelectorAll('input, textarea, select').forEach((field) => {
      field.disabled = !visible;
    });
  });

  if (showYearTier && !isAdmin) {
    syncYearFieldAccess(getSidebarEls(doc), mod, context);
  }
}

function syncParentLock(els, mode) {
  if (!els.parent || !els.parentGroup) return;
  const locked = mode === 'edit' && isQueuedMode();
  els.parent.disabled = locked;
  let hint = document.getElementById('parent-locked-hint');
  if (locked) {
    if (!hint) {
      hint = Object.assign(document.createElement('span'), {
        id: 'parent-locked-hint', className: 'field-hint parent-locked-hint',
      });
      els.parentGroup.appendChild(hint);
    }
    hint.textContent = 'Re-parenting requires an admin while moderation is enabled.';
    hint.hidden = false;
  } else if (hint) hint.hidden = true;
}

const showError = (el, msg) => { if (el) { el.textContent = msg; el.hidden = false; } };
const clearError = (el) => { if (el) { el.textContent = ''; el.hidden = true; } };
const setMarried = (els, on) => { if (els.married) els.married.checked = !!on; if (els.spouseFields) els.spouseFields.hidden = !on; };
const setLiving = (els, alive) => { if (els.living) els.living.checked = !!alive; if (els.deathField) els.deathField.hidden = !!alive; if (alive && els.death) els.death.value = ''; };
const setSpouseLiving = (els, alive) => { if (els.spouseLiving) els.spouseLiving.checked = !!alive; if (els.spouseDeathField) els.spouseDeathField.hidden = !!alive; if (alive && els.spouseDeath) els.spouseDeath.value = ''; };

export function collectForm(els) {
  const genderEl = els.form.querySelector('[name="gender"]:checked');
  const spouseGenderEl = els.form.querySelector('[name="spouse_gender"]:checked');
  const married = !!(els.married && els.married.checked);
  const intOrNull = (el) => (el.value ? parseInt(el.value, 10) : null);

  const data = {
    name_en: els.nameEn.value.trim(),
    name_hi: els.nameHi.value.trim() || null,
    gender: genderEl ? genderEl.value : 'M',
    spouse_en: married && els.spouseEn ? (els.spouseEn.value.trim() || null) : null,
    spouse_hi: married && els.spouseHi ? (els.spouseHi.value.trim() || null) : null,
    spouse_gender: married && spouseGenderEl ? spouseGenderEl.value : null,
  };

  const deceased = Boolean(els.living && !els.living.checked);
  const spouseDeceased = married && Boolean(els.spouseLiving && !els.spouseLiving.checked);
  if (els.living && !els.living.disabled) data.deceased = deceased;
  if (els.birth && !els.birth.disabled) data.birth_year = intOrNull(els.birth);
  if (els.death && !els.death.disabled) data.death_year = deceased ? intOrNull(els.death) : null;
  if (married && els.spouseLiving && !els.spouseLiving.disabled) data.spouse_deceased = spouseDeceased;
  if (married && els.spouseBirth && !els.spouseBirth.disabled) data.spouse_birth_year = intOrNull(els.spouseBirth);
  if (married && els.spouseDeath && !els.spouseDeath.disabled) {
    data.spouse_death_year = spouseDeceased ? intOrNull(els.spouseDeath) : null;
  }
  if (els.seq && !els.seq.disabled) data.sequence = intOrNull(els.seq);
  if (els.notes && !els.notes.disabled) data.notes = els.notes.value.trim() || null;
  return data;
}

function hasChanges(current, data) {
  const norm = (v) => (v === '' || v === null || v === undefined ? null : v);
  return Object.keys(data).some((k) => {
    const incoming = k === 'name_en' && typeof data[k] === 'string' ? data[k].trim() : data[k];
    const a = norm(incoming);
    const b = norm(current[k]);
    return (a !== null || b !== null) && (a === null || b === null || String(a) !== String(b));
  });
}

function populateForm(els, person) {
  els.nameEn.value = person.name_en || '';
  els.nameHi.value = person.name_hi || '';
  const setVal = (el, v) => { if (el) el.value = v != null ? v : ''; };
  setVal(els.birth, person.birth_year);
  setVal(els.death, person.death_year);
  setVal(els.seq, person.sequence);
  setVal(els.spouseEn, person.spouse_en || '');
  setVal(els.spouseHi, person.spouse_hi || '');
  setVal(els.spouseBirth, person.spouse_birth_year);
  setVal(els.spouseDeath, person.spouse_death_year);
  setVal(els.notes, person.notes || '');

  const genderRadio = els.form.querySelector(`[name="gender"][value="${cssEscape(person.gender || 'M')}"]`);
  if (genderRadio) genderRadio.checked = true;
  if (person.spouse_gender) {
    const sgRadio = els.form.querySelector(`[name="spouse_gender"][value="${cssEscape(person.spouse_gender)}"]`);
    if (sgRadio) sgRadio.checked = true;
  }
  setMarried(els, !!(person.spouse_en || person.spouse_hi));
  setLiving(els, !(person.deceased || person.death_year != null));
  setSpouseLiving(els, !(person.spouse_deceased || person.spouse_death_year != null));
}

function resetForm(els) {
  els.form.reset();
  clearError(els.error);
  setMarried(els, false);
  setLiving(els, true);
  setSpouseLiving(els, true);
  const isMock = getState().isMock;
  for (const id of ['chips-name', 'chips-spouse']) {
    const c = document.getElementById(id);
    if (!c) continue;
    c.textContent = '';
    if (isMock) {
      const span = document.createElement('span');
      span.className = 'chip-msg';
      span.textContent = DEMO_UNAVAILABLE_MSG;
      c.appendChild(span);
    }
  }
  const btnAddChild = document.getElementById('btn-add-child');
  if (btnAddChild) btnAddChild.hidden = true;
}

function openSidebar(els) {
  els.sidebar.inert = false;
  els.sidebar.removeAttribute('inert');
  els.sidebar.classList.add('open');
  els.sidebar.setAttribute('aria-hidden', 'false');
  els.nameEn.focus();
}

export function closeSidebar() {
  const els = getSidebarEls();
  if (!els.sidebar) return;
  els.sidebar.classList.remove('open');
  els.sidebar.setAttribute('aria-hidden', 'true');
  els.sidebar.inert = true;
  els.sidebar.setAttribute('inert', '');
  sidebarMode = 'new';
  sidebarPersonId = null;
  sidebarOrigParentId = null;
}

function populateParentOptions(els, selectedId, excludeIds) {
  if (!els.parent) return;
  const skip = excludeIds || new Set();
  els.parent.textContent = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = '— none (root) —';
  els.parent.appendChild(noneOpt);

  for (const p of (getState().persons || [])) {
    if (skip.has(p.id) || isPendingCreate(p)) continue;
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name_en || '(unnamed)';
    if (p.id === selectedId) opt.selected = true;
    els.parent.appendChild(opt);
  }
}

export function openNew(parentId) {
  if (getState().locked) return;
  if (parentId && isPendingCreate(parentId)) {
    notify('Wait for admin approval before adding children to this pending person.');
    return;
  }
  const els = getSidebarEls();
  if (!els.sidebar) return;
  sidebarMode = 'new';
  sidebarPersonId = null;

  resetForm(els);
  applyAdminTier(null, null, { mode: 'new' });
  populateParentOptions(els, parentId || '');
  syncParentLock(els, 'new');
  if (els.parentGroup) els.parentGroup.hidden = false;
  els.title.textContent = parentId ? 'Add Child' : 'Add Person';
  els.btnDelete.hidden = true;
  openSidebar(els);
}

export function openEdit(personId) {
  if (getState().locked) return;
  const person = (getState().persons || []).find((p) => p.id === personId);
  if (isPendingCreate(personId) || isPendingCreate(person)) {
    notify('This person is waiting for admin approval and cannot be edited yet.');
    return;
  }
  const els = getSidebarEls();
  if (!els.sidebar || !person) return;
  sidebarMode = 'edit';
  sidebarPersonId = personId;

  resetForm(els);
  sidebarOrigParentId = findParentId(personId);
  const exclude = descendantsOf(personId);
  exclude.add(personId);
  populateParentOptions(els, sidebarOrigParentId, exclude);
  syncParentLock(els, 'edit');
  if (els.parentGroup) els.parentGroup.hidden = false;
  els.title.textContent = 'Edit Person';
  els.btnDelete.hidden = false;
  els.btnDelete.disabled = false;
  const btnAddChild = document.getElementById('btn-add-child');
  if (btnAddChild) btnAddChild.hidden = false;
  populateForm(els, person);
  applyAdminTier(null, null, { mode: 'edit', person });
  openSidebar(els);
}

async function handleSubmit(e) {
  e.preventDefault();
  const els = getSidebarEls();
  clearError(els.error);

  const data = collectForm(els);
  if (!data.name_en) { showError(els.error, 'Name (English) is required.'); return; }
  const selectedParent = (els.parent && els.parent.value) || null;
  if (sidebarMode === 'new' && !selectedParent && (getState().persons || []).length > 0) {
    showError(els.error, 'Select a parent — the tree already has a root.');
    return;
  }

  els.btnSave.disabled = true;
  try {
    if (sidebarMode === 'new') {
      const result = await window.mutate.createPersonWithParent(data, selectedParent);
      if (!result.pending && !result.noop) setState({ persons: result.persons, relationships: result.relationships });
    } else {
      const parentLocked = Boolean(els.parent && els.parent.disabled);
      const nextParent = parentLocked ? (sidebarOrigParentId || null) : ((els.parent && els.parent.value) || null);
      const reparent = { changed: !parentLocked && nextParent !== (sidebarOrigParentId || null), to: nextParent };
      const current = (getState().persons || []).find((p) => p.id === sidebarPersonId);
      if (current && !reparent.changed && !hasChanges(current, data)) {
        notify('No changes to save');
        closeSidebar();
        return;
      }
      const result = await window.mutate.updatePerson(sidebarPersonId, data, reparent);
      if (!result.pending && !result.noop) setState({ persons: result.persons, relationships: result.relationships });
    }
    closeSidebar();
  } catch (err) {
    showError(els.error, err.message || 'Save failed. Please try again.');
  } finally {
    els.btnSave.disabled = false;
  }
}

async function handleDelete() {
  if (!sidebarPersonId) return;
  const confirmMsg = isQueuedMode()
    ? 'Submit a request to delete this person for admin approval?'
    : 'Delete this person? This cannot be undone.';
  if (!confirm(confirmMsg)) return;

  const els = getSidebarEls();
  els.btnDelete.disabled = true;
  try {
    const result = await window.mutate.deletePerson(sidebarPersonId);
    closeSidebar();
    if (!result.pending && !result.noop) setState({ persons: result.persons, relationships: result.relationships });
  } catch (err) {
    showError(els.error, err.message || 'Delete failed.');
  } finally {
    els.btnDelete.disabled = false;
  }
}

export function initSidebar({ client } = {}) {
  const els = getSidebarEls();
  if (!els.sidebar) return;

  els.btnClose?.addEventListener('click', closeSidebar);
  els.form?.addEventListener('submit', handleSubmit);
  els.form?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
      e.preventDefault();
      if (els.form.requestSubmit) els.form.requestSubmit(); else handleSubmit(e);
    }
  });
  els.btnDelete?.addEventListener('click', handleDelete);
  els.married?.addEventListener('change', () => setMarried(els, els.married.checked));
  els.living?.addEventListener('change', () => {
    setLiving(els, els.living.checked);
    syncYearFieldAccess(els, getState().moderation || {}, { mode: sidebarMode });
  });
  els.spouseLiving?.addEventListener('change', () => {
    setSpouseLiving(els, els.spouseLiving.checked);
    syncYearFieldAccess(els, getState().moderation || {}, { mode: sidebarMode });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.getElementById('sidebar')?.classList.contains('open')) closeSidebar();
  });
  document.getElementById('btn-add-child')?.addEventListener('click', () => {
    const parentId = sidebarPersonId;
    closeSidebar();
    openNew(parentId);
  });
  document.getElementById('btn-add-person')?.addEventListener('click', () => openNew(null));

  const isMock = Boolean(client ? client.isMock : getState().isMock);
  const translitOpts = { isMock, client, translit: client ? (t) => client.transliterate(t) : null };
  attachTransliterate(els.nameEn, els.nameHi, translitOpts);
  attachTransliterate(els.spouseEn, els.spouseHi, translitOpts);
}

if (typeof window !== 'undefined') Object.assign(window, { openNew, openEdit, closeSidebar });
