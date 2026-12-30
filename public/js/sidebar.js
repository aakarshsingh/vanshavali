// Person add/edit sidebar.
// Uses non-destructive CSS/attribute toggling (hidden + disabled) for
// .admin-only and .year-tier groups so mid-session unlock works without reload.

import { getState, setState } from './store.js';
import { attachTransliterate, DEMO_UNAVAILABLE_MSG } from './transliterate.js';

let sidebarMode = 'new';
let sidebarPersonId = null;
let sidebarOrigParentId = null;

function findParentId(personId) {
  const rels = getState().relationships || [];
  const rel = rels.find((r) => r.child_id === personId);
  return rel ? rel.parent_id : '';
}

function descendantsOf(personId) {
  const rels = getState().relationships || [];
  const childrenOf = {};
  for (const r of rels) (childrenOf[r.parent_id] = childrenOf[r.parent_id] || []).push(r.child_id);
  const set = new Set();
  (function walk(id) {
    for (const c of (childrenOf[id] || [])) {
      if (!set.has(c)) { set.add(c); walk(c); }
    }
  })(personId);
  return set;
}

function getSidebarEls() {
  return {
    sidebar: document.getElementById('sidebar'),
    title: document.getElementById('sidebar-title'),
    form: document.getElementById('person-form'),
    nameEn: document.getElementById('f-name-en'),
    nameHi: document.getElementById('f-name-hi'),
    birth: document.getElementById('f-birth'),
    death: document.getElementById('f-death'),
    seq: document.getElementById('f-seq'),
    living: document.getElementById('f-living'),
    deathField: document.getElementById('death-field'),
    spouseEn: document.getElementById('f-spouse-en'),
    spouseHi: document.getElementById('f-spouse-hi'),
    spouseBirth: document.getElementById('f-spouse-birth'),
    spouseDeath: document.getElementById('f-spouse-death'),
    spouseLiving: document.getElementById('f-spouse-living'),
    spouseDeathField: document.getElementById('spouse-death-field'),
    notes: document.getElementById('f-notes'),
    married: document.getElementById('f-married'),
    spouseFields: document.getElementById('spouse-fields'),
    parent: document.getElementById('f-parent'),
    parentGroup: document.getElementById('parent-group'),
    btnSave: document.getElementById('btn-save'),
    btnDelete: document.getElementById('btn-delete'),
    btnClose: document.getElementById('sidebar-close'),
    error: document.getElementById('form-error'),
  };
}

// Non-destructive two-tier visibility toggle: hides and disables restricted
// .admin-only / .year-tier groups without removing them from the DOM so a
// mid-session unlock or settings change reveals them without page reload.
export function applyAdminTier(moderationOverride, docOverride) {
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
}

function showError(el, msg) {
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
}

function clearError(el) {
  if (!el) return;
  el.textContent = '';
  el.hidden = true;
}

function setMarried(els, on) {
  if (els.married) els.married.checked = !!on;
  if (els.spouseFields) els.spouseFields.hidden = !on;
}

function setLiving(els, alive) {
  if (els.living) els.living.checked = !!alive;
  if (els.deathField) els.deathField.hidden = !!alive;
  if (alive && els.death) els.death.value = '';
}

function setSpouseLiving(els, alive) {
  if (els.spouseLiving) els.spouseLiving.checked = !!alive;
  if (els.spouseDeathField) els.spouseDeathField.hidden = !!alive;
  if (alive && els.spouseDeath) els.spouseDeath.value = '';
}

export function collectForm(els) {
  const genderEl = els.form.querySelector('[name="gender"]:checked');
  const spouseGenderEl = els.form.querySelector('[name="spouse_gender"]:checked');
  const married = !!(els.married && els.married.checked);

  const data = {
    name_en: els.nameEn.value.trim(),
    name_hi: els.nameHi.value.trim() || null,
    gender: genderEl ? genderEl.value : 'M',
    spouse_en: married && els.spouseEn ? (els.spouseEn.value.trim() || null) : null,
    spouse_hi: married && els.spouseHi ? (els.spouseHi.value.trim() || null) : null,
    spouse_gender: married && spouseGenderEl ? spouseGenderEl.value : null,
  };

  if (els.living && !els.living.disabled) {
    const deceased = !els.living.checked;
    const spouseDeceased = married && !(els.spouseLiving && els.spouseLiving.checked);
    data.birth_year = els.birth && !els.birth.disabled && els.birth.value ? parseInt(els.birth.value, 10) : null;
    data.death_year = deceased && els.death && !els.death.disabled && els.death.value ? parseInt(els.death.value, 10) : null;
    data.deceased = deceased;
    data.spouse_birth_year = married && els.spouseBirth && !els.spouseBirth.disabled && els.spouseBirth.value
      ? parseInt(els.spouseBirth.value, 10) : null;
    data.spouse_death_year = spouseDeceased && els.spouseDeath && !els.spouseDeath.disabled && els.spouseDeath.value
      ? parseInt(els.spouseDeath.value, 10) : null;
    data.spouse_deceased = spouseDeceased;
  }

  if (els.seq && !els.seq.disabled) data.sequence = els.seq.value ? parseInt(els.seq.value, 10) : null;
  if (els.notes && !els.notes.disabled) data.notes = els.notes.value.trim() || null;
  return data;
}

function hasChanges(current, data) {
  const norm = (v) => (v === '' || v === null || v === undefined ? null : v);
  return Object.keys(data).some((k) => {
    let incoming = data[k];
    if (k === 'name_en' && typeof incoming === 'string') incoming = incoming.trim();
    const a = norm(incoming);
    const b = norm(current[k]);
    if (a === null && b === null) return false;
    return a === null || b === null || String(a) !== String(b);
  });
}

function populateForm(els, person) {
  els.nameEn.value = person.name_en || '';
  els.nameHi.value = person.name_hi || '';
  if (els.birth) els.birth.value = person.birth_year != null ? person.birth_year : '';
  if (els.death) els.death.value = person.death_year != null ? person.death_year : '';
  if (els.seq) els.seq.value = person.sequence != null ? person.sequence : '';
  if (els.spouseEn) els.spouseEn.value = person.spouse_en || '';
  if (els.spouseHi) els.spouseHi.value = person.spouse_hi || '';
  if (els.spouseBirth) els.spouseBirth.value = person.spouse_birth_year != null ? person.spouse_birth_year : '';
  if (els.spouseDeath) els.spouseDeath.value = person.spouse_death_year != null ? person.spouse_death_year : '';
  if (els.notes) els.notes.value = person.notes || '';

  const genderRadio = els.form.querySelector(`[name="gender"][value="${person.gender || 'M'}"]`);
  if (genderRadio) genderRadio.checked = true;
  const spouseGenderRadio = person.spouse_gender
    ? els.form.querySelector(`[name="spouse_gender"][value="${person.spouse_gender}"]`)
    : null;
  if (spouseGenderRadio) spouseGenderRadio.checked = true;

  setMarried(els, !!(person.spouse_en || person.spouse_hi));
  setLiving(els, !(person.deceased || person.death_year != null));
  setSpouseLiving(els, !(person.spouse_deceased || person.spouse_death_year != null));
}

function resetChips() {
  const isMock = getState().isMock;
  ['chips-name', 'chips-spouse'].forEach((id) => {
    const c = document.getElementById(id);
    if (!c) return;
    c.textContent = '';
    if (isMock) {
      const span = document.createElement('span');
      span.className = 'chip-msg';
      span.textContent = DEMO_UNAVAILABLE_MSG;
      c.appendChild(span);
    }
  });
}

function resetForm(els) {
  els.form.reset();
  clearError(els.error);
  setMarried(els, false);
  setLiving(els, true);
  setSpouseLiving(els, true);
  resetChips();
  const btnAddChild = document.getElementById('btn-add-child');
  if (btnAddChild) btnAddChild.hidden = true;
}

function openSidebar(els) {
  els.sidebar.classList.add('open');
  els.sidebar.setAttribute('aria-hidden', 'false');
  els.nameEn.focus();
}

export function closeSidebar() {
  const els = getSidebarEls();
  if (!els.sidebar) return;
  els.sidebar.classList.remove('open');
  els.sidebar.setAttribute('aria-hidden', 'true');
  sidebarMode = 'new';
  sidebarPersonId = null;
  sidebarOrigParentId = null;
}

function populateParentOptions(els, selectedId, excludeIds) {
  if (!els.parent) return;
  const persons = getState().persons || [];
  const skip = excludeIds || new Set();
  els.parent.textContent = '';

  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = '— none (root) —';
  els.parent.appendChild(noneOpt);

  for (const p of persons) {
    if (skip.has(p.id)) continue;
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name_en || '(unnamed)';
    if (p.id === selectedId) opt.selected = true;
    els.parent.appendChild(opt);
  }
}

export function openNew(parentId) {
  if (getState().locked) return;
  applyAdminTier();
  const els = getSidebarEls();
  if (!els.sidebar) return;

  sidebarMode = 'new';
  sidebarPersonId = null;

  resetForm(els);
  populateParentOptions(els, parentId || '');
  if (els.parentGroup) els.parentGroup.hidden = false;
  els.title.textContent = parentId ? 'Add Child' : 'Add Person';
  els.btnDelete.hidden = true;
  openSidebar(els);
}

export function openEdit(personId) {
  if (getState().locked) return;
  applyAdminTier();
  const els = getSidebarEls();
  if (!els.sidebar) return;

  const person = (getState().persons || []).find((p) => p.id === personId);
  if (!person) return;

  sidebarMode = 'edit';
  sidebarPersonId = personId;

  resetForm(els);
  sidebarOrigParentId = findParentId(personId);
  const exclude = descendantsOf(personId);
  exclude.add(personId);
  populateParentOptions(els, sidebarOrigParentId, exclude);
  if (els.parentGroup) els.parentGroup.hidden = false;
  els.title.textContent = 'Edit Person';
  els.btnDelete.hidden = false;
  els.btnDelete.disabled = false;
  const btnAddChild = document.getElementById('btn-add-child');
  if (btnAddChild) btnAddChild.hidden = false;
  populateForm(els, person);
  openSidebar(els);
}

async function handleSubmit(e) {
  e.preventDefault();
  const els = getSidebarEls();
  clearError(els.error);

  const data = collectForm(els);
  if (!data.name_en) {
    showError(els.error, 'Name (English) is required.');
    return;
  }

  const selectedParent = (els.parent && els.parent.value) || null;
  const hasNodes = (getState().persons || []).length > 0;
  if (sidebarMode === 'new' && !selectedParent && hasNodes) {
    showError(els.error, 'Select a parent — the tree already has a root.');
    return;
  }

  els.btnSave.disabled = true;
  try {
    if (sidebarMode === 'new') {
      const result = await window.mutate.createPersonWithParent(data, selectedParent);
      if (!result.pending) {
        setState({ persons: result.persons, relationships: result.relationships });
      }
    } else {
      const selectedParentNow = (els.parent && els.parent.value) || null;
      const reparent = {
        changed: selectedParentNow !== (sidebarOrigParentId || null),
        to: selectedParentNow,
      };
      const current = (getState().persons || []).find((p) => p.id === sidebarPersonId);
      if (current && !reparent.changed && !hasChanges(current, data)) {
        if (window.overlay && window.overlay.toast) window.overlay.toast('No changes to save');
        closeSidebar();
        return;
      }
      const result = await window.mutate.updatePerson(sidebarPersonId, data, reparent);
      if (!result.pending) {
        setState({ persons: result.persons, relationships: result.relationships });
      }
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
  if (!confirm('Delete this person? This cannot be undone.')) return;

  const els = getSidebarEls();
  els.btnDelete.disabled = true;
  try {
    const result = await window.mutate.deletePerson(sidebarPersonId);
    closeSidebar();
    if (!result.pending) {
      setState({ persons: result.persons, relationships: result.relationships });
    }
  } catch (err) {
    showError(els.error, err.message || 'Delete failed.');
  } finally {
    els.btnDelete.disabled = false;
  }
}

export function initSidebar({ client } = {}) {
  const els = getSidebarEls();
  if (!els.sidebar) return;

  els.btnClose && els.btnClose.addEventListener('click', closeSidebar);
  els.form && els.form.addEventListener('submit', handleSubmit);
  els.form && els.form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
      e.preventDefault();
      if (els.form.requestSubmit) els.form.requestSubmit(); else handleSubmit(e);
    }
  });
  els.btnDelete && els.btnDelete.addEventListener('click', handleDelete);
  els.married && els.married.addEventListener('change', () => setMarried(els, els.married.checked));
  els.living && els.living.addEventListener('change', () => setLiving(els, els.living.checked));
  els.spouseLiving && els.spouseLiving.addEventListener('change', () => setSpouseLiving(els, els.spouseLiving.checked));

  const btnAddChild = document.getElementById('btn-add-child');
  btnAddChild && btnAddChild.addEventListener('click', () => {
    const parentId = sidebarPersonId;
    closeSidebar();
    openNew(parentId);
  });

  const btnAddPerson = document.getElementById('btn-add-person');
  btnAddPerson && btnAddPerson.addEventListener('click', () => openNew(null));

  const isMock = Boolean(client ? client.isMock : getState().isMock);
  const translitOpts = {
    isMock,
    client,
    translit: client ? (t) => client.transliterate(t) : null,
  };
  attachTransliterate(els.nameEn, els.nameHi, translitOpts);
  attachTransliterate(els.spouseEn, els.spouseHi, translitOpts);
}

if (typeof window !== 'undefined') {
  window.openNew = openNew;
  window.openEdit = openEdit;
  window.closeSidebar = closeSidebar;
}
