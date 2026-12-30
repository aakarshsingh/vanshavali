// People Manager and shared person-form/graph helpers for Village Admin.
// Uses strict DOM builders (createElement + textContent) with zero raw HTML injection.

import { attachTransliterate } from '../transliterate.js';

export const FIELD_LABELS = {
  name_en: 'Name', name_hi: 'Name (Hindi)', birth_year: 'Birth year', death_year: 'Death year',
  deceased: 'Deceased', spouse_en: 'Spouse', spouse_hi: 'Spouse (Hindi)',
  spouse_birth_year: 'Spouse birth year', spouse_death_year: 'Spouse death year',
  spouse_deceased: 'Spouse deceased', spouse_gender: 'Spouse gender', gender: 'Gender',
  notes: 'Notes', sequence: 'Sequence', title_en: 'Title', title_hi: 'Title (Hindi)',
  focal_person_id: 'Focal person', ancestor_strip_enabled: 'Ancestor strip',
  ancestor_era_caption: 'Era caption', moderation_enabled: 'Moderation',
  show_years_deceased: 'Deceased years', show_birth_year_living: 'Living birth year',
  parent_id: 'Parent', child_id: 'Child',
};
export const SKIP_FIELDS = new Set(['x_pos', 'y_pos', 'id', 'tree_id', 'updated_at', 'created_at']);
export const PERSON_EDIT_FIELDS = [
  ['name_en', 'text'], ['name_hi', 'text', true], ['gender', 'select', ['M', 'F', 'other']],
  ['birth_year', 'number'], ['death_year', 'number'], ['deceased', 'checkbox'], ['sequence', 'number'],
  ['spouse_en', 'text'], ['spouse_hi', 'text', true], ['spouse_gender', 'select', ['', 'M', 'F', 'other']],
  ['spouse_birth_year', 'number'], ['spouse_death_year', 'number'], ['spouse_deceased', 'checkbox'],
  ['notes', 'textarea'],
];

export const fmtVal = (v) => (v === null || v === undefined || v === '' ? '—' : (v === true ? 'yes' : (v === false ? 'no' : String(v))));
export const pName = (p) => (p ? (p.name_en || p.name_hi || '(unnamed)') : '(unnamed)');
const personYears = (p) => {
  const b = p.birth_year != null && p.birth_year !== '' ? p.birth_year : null;
  const d = p.death_year != null && p.death_year !== '' ? p.death_year : null;
  return b && d ? `${b}–${d}` : (b ? `b. ${b}` : (d ? `d. ${d}` : ''));
};

export function changedKeys(before, payload) {
  const norm = (v) => (v === '' || v === null || v === undefined ? null : v);
  const out = {};
  for (const k of Object.keys(payload)) {
    const incoming = k === 'name_en' && typeof payload[k] === 'string' ? payload[k].trim() : payload[k];
    const a = norm(incoming);
    const b = norm(before[k]);
    if (a !== b && (a === null || b === null || String(a) !== String(b))) out[k] = incoming;
  }
  return out;
}

export function validatePersonData(data) {
  if (!data.name_en) return 'Name (English) is required.';
  if (data.birth_year != null && data.death_year != null && data.death_year < data.birth_year) {
    return 'Death year cannot be earlier than birth year.';
  }
  if (data.spouse_birth_year != null && data.spouse_death_year != null && data.spouse_death_year < data.spouse_birth_year) {
    return 'Spouse death year cannot be earlier than spouse birth year.';
  }
  if (data.sequence != null && data.sequence < 1) return 'Sequence must be 1 or greater.';
  return '';
}

export function buildGraphMeta(persons, relationships) {
  const byId = Object.fromEntries(persons.map((p) => [p.id, p]));
  const parentOf = {};
  const relByChild = {};
  const childrenOf = {};
  for (const r of relationships || []) {
    if (!byId[r.parent_id] || !byId[r.child_id]) continue;
    if (!parentOf[r.child_id]) parentOf[r.child_id] = r.parent_id;
    (relByChild[r.child_id] = relByChild[r.child_id] || []).push(r);
    (childrenOf[r.parent_id] = childrenOf[r.parent_id] || []).push(r.child_id);
  }
  const genOf = {};
  const queue = persons.filter((p) => !parentOf[p.id]).map((p) => [p.id, 1]);
  for (let i = 0; i < queue.length; i += 1) {
    const [id, gen] = queue[i];
    if (genOf[id] !== undefined) continue;
    genOf[id] = gen;
    for (const cid of childrenOf[id] || []) if (genOf[cid] === undefined) queue.push([cid, gen + 1]);
  }
  for (const p of persons) if (genOf[p.id] === undefined) genOf[p.id] = 1;
  const descendantsOf = (rootId) => {
    const seen = new Set([rootId]);
    const stack = [rootId];
    while (stack.length) {
      const cur = stack.pop();
      for (const cid of childrenOf[cur] || []) if (!seen.has(cid)) { seen.add(cid); stack.push(cid); }
    }
    return seen;
  };
  return { byId, parentOf, relByChild, genOf, descendantsOf };
}

export function buildParentSelect(h, people, { id, name, value, excludeIds = new Set(), className }) {
  const sel = h('select', { id, name, class: className });
  sel.append(h('option', { value: '', text: '(None — root)' }));
  for (const p of people.slice().sort((a, b) => pName(a).localeCompare(pName(b)))) {
    if (excludeIds.has(p.id)) continue;
    const opt = h('option', { value: p.id, text: p.name_hi ? `${pName(p)} (${p.name_hi})` : pName(p) });
    if (p.id === value) opt.selected = true;
    sel.append(opt);
  }
  sel.value = value || '';
  return sel;
}

export function buildPersonFields(h, { doc, client, people }, initial, { prefix, includeParent, parentId, excludeIds } = {}) {
  const grid = h('div', { class: 'pe-grid' });
  const controls = {};
  if (includeParent) {
    const sel = buildParentSelect(h, people, { id: prefix ? `${prefix}-parent` : undefined, name: 'parent_id', value: parentId || '', excludeIds });
    controls.parent_id = sel;
    grid.append(h('label', {}, ['Parent', sel]));
  }
  for (const [k, type, extra] of PERSON_EDIT_FIELDS) {
    const id = prefix ? `${prefix}-${k}` : undefined;
    const labelText = FIELD_LABELS[k] || k;
    if (type === 'checkbox') {
      const input = h('input', { type: 'checkbox', id, name: k });
      input.checked = initial[k] === true;
      controls[k] = input;
      grid.append(h('label', { class: 'switch' }, [h('span', { text: labelText }), input]));
    } else if (type === 'select') {
      const input = h('select', { id, name: k });
      for (const o of extra) { const opt = h('option', { value: o, text: o || '—' }); if ((initial[k] || '') === o) opt.selected = true; input.append(opt); }
      input.value = initial[k] || '';
      controls[k] = input;
      grid.append(h('label', {}, [labelText, input]));
    } else if (type === 'textarea') {
      const input = h('textarea', { id, name: k, rows: '3' });
      input.value = initial[k] == null ? '' : String(initial[k]);
      controls[k] = input;
      grid.append(h('label', {}, [labelText, input]));
    } else {
      const input = h('input', { type, id, name: k, class: extra ? 'devanagari-text' : undefined });
      input.value = initial[k] == null ? '' : String(initial[k]);
      const chips = (k === 'name_en' || k === 'spouse_en') ? h('div', { class: 'chip-row' }) : null;
      controls[k] = input;
      grid.append(h('label', {}, [labelText, input, chips]));
    }
  }
  if (typeof document !== 'undefined' && doc === document) {
    attachTransliterate(controls.name_en, controls.name_hi, { isMock: client.isMock, client });
    attachTransliterate(controls.spouse_en, controls.spouse_hi, { isMock: client.isMock, client });
  }
  return { grid, controls };
}

export function readPersonFields(controls, { includeParent = false } = {}) {
  const data = {};
  for (const [k, type] of PERSON_EDIT_FIELDS) {
    const el = controls[k];
    if (!el) continue;
    if (type === 'checkbox') data[k] = el.checked;
    else if (type === 'number') data[k] = el.value === '' ? null : parseInt(el.value, 10);
    else { const v = (el.value || '').trim(); data[k] = v === '' ? null : v; }
  }
  if (includeParent && controls.parent_id) data.parent_id = controls.parent_id.value || null;
  return data;
}

export function createPeopleController({ doc, win, client, h, setMsg, withBusy, onUnauthorized, onPeopleUpdated, onSyncAfterMutation }) {
  let people = [];
  let relationships = [];
  let treeMeta = {};
  let graph = buildGraphMeta([], []);
  let peopleFilter = '';
  let peopleScrollTop = 0;
  let reparentId = null;
  let refs = null;

  function snapshotScroll() {
    const list = refs && refs.peopleBox ? refs.peopleBox.querySelector('.people-list') : null;
    if (list) peopleScrollTop = list.scrollTop || 0;
  }

  async function reparentPerson(personId, newParentId) {
    const oldRels = graph.relByChild[personId] || [];
    const targetParent = newParentId || null;
    if (targetParent && oldRels.length === 1 && oldRels[0].parent_id === targetParent) return false;
    if (!targetParent && oldRels.length === 0) return false;
    if (targetParent && !oldRels.some((r) => r.parent_id === targetParent)) {
      await client.createRelationship(targetParent, personId);
    }
    for (const rel of oldRels) if (rel.parent_id !== targetParent) await client.deleteRelationship(rel.id);
    return true;
  }

  function renderPeopleList() {
    if (!refs) return;
    const box = refs.peopleBox;
    box.textContent = '';
    const filterInput = h('input', { type: 'text', id: 'people-filter', placeholder: 'Filter by person or spouse name…', autocomplete: 'off' });
    filterInput.value = peopleFilter;
    const addBtn = h('button', { type: 'button', class: 'btn', id: 'btn-add-person', text: '+ Add person' });
    const countNote = h('div', { class: 'muted people-filtered-count', id: 'people-filtered-count' });
    addBtn.addEventListener('click', () => { snapshotScroll(); openPersonForm(null); });
    box.append(h('div', { class: 'people-bar' }, [filterInput, addBtn]), countNote);

    if (!people.length) {
      refs.peopleCount.textContent = '';
      countNote.textContent = '0 people';
      box.append(h('p', { class: 'muted', text: 'No people yet.' }));
      return;
    }

    const listEl = h('div', { class: 'people-list' });
    for (const p of people.slice().sort((a, b) => pName(a).localeCompare(pName(b)))) {
      const parent = graph.parentOf[p.id] ? graph.byId[graph.parentOf[p.id]] : null;
      const years = personYears(p);
      const searchStr = `${p.name_en || ''} ${p.name_hi || ''} ${p.spouse_en || ''} ${p.spouse_hi || ''}`.toLowerCase();
      const rowNodes = [
        h('div', { class: 'people-row-top' }, [
          h('div', { class: 'people-row-main' }, [
            h('span', { class: 'people-name', text: pName(p) }),
            p.spouse_en ? h('span', { class: 'muted', text: `& ${p.spouse_en}` }) : null,
            years ? h('span', { class: 'muted', text: years }) : null,
          ]),
          h('div', { class: 'people-row-actions' }, [
            h('button', { type: 'button', class: 'btn btn-ghost', 'data-reparent': p.id, text: 'Re-parent' }),
            h('button', { type: 'button', class: 'btn btn-ghost', 'data-edit': p.id, text: 'Edit' }),
          ]),
        ]),
        h('div', { class: 'people-row-meta' }, [
          h('span', { class: 'badge', text: `Gen ${graph.genOf[p.id] || 1}` }),
          h('span', { class: 'muted', text: parent ? `Parent: ${pName(parent)}` : 'Root' }),
        ]),
      ];

      if (reparentId === p.id) {
        const sel = buildParentSelect(h, people, { name: 'parent_id', value: graph.parentOf[p.id] || '', excludeIds: graph.descendantsOf(p.id), className: 'reparent-select' });
        const saveBtn = h('button', { type: 'submit', class: 'btn', text: 'Save parent' });
        const cancelBtn = h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel' });
        const errEl = h('div', { class: 'form-error', hidden: true });
        cancelBtn.addEventListener('click', () => { snapshotScroll(); reparentId = null; renderPeopleList(); });
        const rpForm = h('form', { class: 'reparent-form', novalidate: 'true' }, [
          h('label', {}, ['New parent', sel]), h('div', { class: 'pe-actions' }, [saveBtn, cancelBtn]), errEl,
        ]);
        rpForm.addEventListener('submit', async (e) => {
          e.preventDefault(); setMsg(errEl, ''); snapshotScroll();
          try {
            await withBusy(saveBtn, 'Saving…', async () => {
              await reparentPerson(p.id, sel.value || null);
              reparentId = null;
              await onSyncAfterMutation();
            });
          } catch (err) { if (!onUnauthorized(err)) setMsg(errEl, err.message); }
        });
        rowNodes.push(rpForm);
      }
      listEl.append(h('div', { class: 'people-row', 'data-search': searchStr }, rowNodes));
    }

    const applyFilter = () => {
      peopleFilter = filterInput.value;
      const q = peopleFilter.trim().toLowerCase();
      let shown = 0;
      listEl.querySelectorAll('.people-row').forEach((row) => {
        const match = !q || (row.getAttribute('data-search') || '').includes(q);
        row.hidden = !match;
        if (match) shown += 1;
      });
      refs.peopleCount.textContent = q ? `(${shown} / ${people.length})` : `(${people.length})`;
      countNote.textContent = q ? `Showing ${shown} of ${people.length}` : `${people.length} people`;
    };
    filterInput.addEventListener('input', applyFilter);
    listEl.addEventListener('scroll', () => { peopleScrollTop = listEl.scrollTop || 0; });
    listEl.addEventListener('click', (e) => {
      const editBtn = e.target?.closest ? e.target.closest('[data-edit]') : null;
      if (editBtn) { snapshotScroll(); reparentId = null; openPersonForm(editBtn.getAttribute('data-edit')); return; }
      const rpBtn = e.target?.closest ? e.target.closest('[data-reparent]') : null;
      if (rpBtn) { snapshotScroll(); const id = rpBtn.getAttribute('data-reparent'); reparentId = reparentId === id ? null : id; renderPeopleList(); }
    });

    box.append(listEl);
    applyFilter();
    listEl.scrollTop = peopleScrollTop;
  }

  function openPersonForm(id) {
    if (!refs) return;
    const isEdit = Boolean(id);
    const person = isEdit ? people.find((p) => p.id === id) : null;
    if (isEdit && !person) { reloadPeople(); return; }
    const currentParent = isEdit ? (graph.parentOf[id] || null) : null;
    const box = refs.peopleBox;
    box.textContent = '';

    const backBtn = h('button', { type: 'button', class: 'btn btn-ghost', text: '← Back' });
    backBtn.addEventListener('click', renderPeopleList);
    const { grid, controls } = buildPersonFields(h, { doc, client, people }, person || { gender: 'M', deceased: false, spouse_deceased: false }, {
      prefix: 'pe', includeParent: true, parentId: currentParent, excludeIds: isEdit ? graph.descendantsOf(id) : new Set(),
    });
    const saveBtn = h('button', { type: 'submit', class: 'btn', text: isEdit ? 'Save changes' : 'Add person' });
    const actions = [saveBtn];
    const errEl = h('div', { class: 'form-error', id: 'pe-error', hidden: true });
    const okEl = h('div', { class: 'form-ok', id: 'pe-ok', hidden: true });

    if (isEdit) {
      const delBtn = h('button', { type: 'button', class: 'btn btn-danger', text: 'Delete' });
      delBtn.addEventListener('click', async () => {
        if (win?.confirm && !win.confirm(`Delete ${pName(person)}? This also removes their family links.`)) return;
        setMsg(errEl, '');
        try { await withBusy(delBtn, 'Deleting…', async () => { await client.deletePerson(id); await onSyncAfterMutation(); }); }
        catch (err) { if (!onUnauthorized(err)) setMsg(errEl, err.message); }
      });
      actions.push(delBtn);
    }

    const form = h('form', { id: isEdit ? 'people-edit-form' : 'people-add-form', novalidate: 'true' }, [
      h('div', { class: 'pe-head' }, [backBtn, h('span', { class: 'pe-title', text: isEdit ? pName(person) : 'Add Person' })]),
      grid, h('div', { class: 'pe-actions' }, actions), errEl, okEl,
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); setMsg(errEl, ''); setMsg(okEl, '');
      const data = readPersonFields(controls, { includeParent: true });
      const errMsg = validatePersonData(data);
      if (errMsg) { setMsg(errEl, errMsg); return; }
      const { parent_id: newParent, ...fields } = data;
      try {
        await withBusy(saveBtn, 'Saving…', async () => {
          if (!isEdit) { await client.createPerson({ ...fields, parent_id: newParent }); }
          else {
            const diff = changedKeys(person, fields);
            const parentChanged = (newParent || null) !== currentParent;
            if (Object.keys(diff).length === 0 && !parentChanged) { setMsg(okEl, 'No changes to save.'); return; }
            if (Object.keys(diff).length > 0) await client.updatePerson(id, diff);
            if (parentChanged) await reparentPerson(id, newParent);
          }
          await onSyncAfterMutation();
        });
      } catch (err) { if (!onUnauthorized(err)) setMsg(errEl, err.message); }
    });
    box.append(form);
  }

  async function reloadPeople() {
    if (!refs) return [];
    snapshotScroll();
    try {
      const data = typeof client.getTree === 'function' ? await client.getTree() : { persons: await client.listPersons(), relationships: [], tree: {} };
      people = (data && data.persons) || [];
      relationships = (data && data.relationships) || [];
      treeMeta = (data && data.tree) || {};
      graph = buildGraphMeta(people, relationships);
    } catch (err) {
      if (!onUnauthorized(err)) { refs.peopleBox.textContent = ''; refs.peopleBox.append(h('div', { class: 'form-error', text: err.message })); }
      return [];
    }
    renderPeopleList();
    if (onPeopleUpdated) onPeopleUpdated(people);
    return people;
  }

  function buildCard() {
    const peopleCount = h('span', { class: 'count', id: 'people-count' });
    const peopleBox = h('div', { id: 'people-box' }, [h('p', { class: 'muted', text: 'Loading…' })]);
    refs = { peopleCount, peopleBox };
    return h('section', { class: 'admin-card admin-wide', id: 'people-card' }, [h('h2', {}, ['People ', peopleCount]), peopleBox]);
  }

  return { buildCard, reloadPeople, getState: () => ({ people, relationships, treeMeta, graph }) };
}
