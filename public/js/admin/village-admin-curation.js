// Companion ES module for Village-Admin People, Pending Queue, and History cards.
// Uses strict DOM builders (createElement + textContent) with zero raw HTML injection.

import { attachTransliterate } from '../transliterate.js';

const FIELD_LABELS = {
  name_en: 'Name', name_hi: 'Name (Hindi)', birth_year: 'Birth year', death_year: 'Death year',
  deceased: 'Deceased', spouse_en: 'Spouse', spouse_hi: 'Spouse (Hindi)',
  spouse_birth_year: 'Spouse birth year', spouse_death_year: 'Spouse death year',
  spouse_deceased: 'Spouse deceased', spouse_gender: 'Spouse gender', gender: 'Gender',
  notes: 'Notes', sequence: 'Sequence', title_en: 'Title', title_hi: 'Title (Hindi)',
  focal_person_id: 'Focal person', ancestor_strip_enabled: 'Ancestor strip',
  ancestor_era_caption: 'Era caption', moderation_enabled: 'Moderation',
  show_years_deceased: 'Deceased years', show_birth_year_living: 'Living birth year',
};
const SKIP_FIELDS = new Set(['x_pos', 'y_pos', 'id', 'tree_id', 'updated_at', 'created_at']);
const PERSON_EDIT_FIELDS = [
  ['name_en', 'text'], ['name_hi', 'text', true], ['gender', 'select', ['M', 'F', 'other']],
  ['birth_year', 'number'], ['death_year', 'number'], ['deceased', 'checkbox'], ['sequence', 'number'],
  ['spouse_en', 'text'], ['spouse_hi', 'text', true], ['spouse_gender', 'select', ['', 'M', 'F', 'other']],
  ['spouse_birth_year', 'number'], ['spouse_death_year', 'number'], ['spouse_deceased', 'checkbox'],
  ['notes', 'textarea'],
];

const fmtVal = (v) => (v === null || v === undefined || v === '' ? '—' : (v === true ? 'yes' : (v === false ? 'no' : String(v))));
const pName = (p) => (p ? (p.name_en || p.name_hi || '(unnamed)') : '(unnamed)');
const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const personYears = (p) => {
  const b = p.birth_year != null && p.birth_year !== '' ? p.birth_year : null;
  const d = p.death_year != null && p.death_year !== '' ? p.death_year : null;
  return b && d ? `${b}–${d}` : (b ? `b. ${b}` : (d ? `d. ${d}` : ''));
};

function changedKeys(before, payload) {
  const norm = (v) => (v === '' || v === null || v === undefined ? null : v);
  const out = {};
  for (const k of Object.keys(payload)) {
    const incoming = k === 'name_en' && typeof payload[k] === 'string' ? payload[k].trim() : payload[k];
    const a = norm(incoming);
    const b = norm(before[k]);
    if (a !== b && (a === null || b === null || String(a) !== String(b))) out[k] = payload[k];
  }
  return out;
}

function describePending(row, personMap) {
  const p = row.payload || {};
  const cur = personMap && personMap[row.target_id];
  if (row.entity === 'person') {
    if (row.op_type === 'create') return `Add person: ${p.name_en || '(unnamed)'}`;
    if (row.op_type === 'update') return `Edit person: ${cur ? pName(cur) : (p.name_en || '…')}`;
    if (row.op_type === 'delete') return `Remove person${cur ? `: ${pName(cur)}` : ''}`;
  }
  if (row.entity === 'relationship') return row.op_type === 'delete' ? 'Remove family link' : 'Add family link';
  return row.entity === 'tree' ? 'Update village settings' : `${row.op_type} ${row.entity}`;
}

function describeResolved(row) {
  const { op_type, entity, before_snapshot: before, after_snapshot: after } = row;
  if (entity === 'person') {
    if (op_type === 'create') return { action: `Added person: ${pName((after && after.person) || after)}` };
    if (op_type === 'delete') return { action: `Removed person: ${pName((before && before.person) || before)}` };
    return { action: `Edited person: ${pName(after || before)}`, before, after };
  }
  if (entity === 'relationship') return { action: op_type === 'delete' ? 'Removed a family link' : 'Added a family link' };
  if (entity === 'tree') return { action: 'Updated village settings', before, after };
  if (entity === 'lineage') return { action: 'Updated ancestor lineage' };
  return { action: `${op_type} ${entity}` };
}

export function createCurationController({ doc, win, client, h, setMsg, withBusy, onUnauthorized, onPeopleUpdated, onDataMutated }) {
  let people = [];
  let refs = null;
  const canTranslit = () => typeof document !== 'undefined' && doc === document;

  function renderDiffNodes(container, before, after) {
    if (!before || !after) return false;
    let count = 0;
    for (const k of Object.keys(after)) {
      if (SKIP_FIELDS.has(k) || before[k] === after[k]) continue;
      count += 1;
      container.append(h('div', { class: 'diff' }, [
        h('span', { class: 'diff-field', text: `${FIELD_LABELS[k] || k} ` }),
        h('span', { class: 'diff-from', text: fmtVal(before[k]) }), ' → ',
        h('span', { class: 'diff-to', text: fmtVal(after[k]) }),
      ]));
    }
    return count > 0;
  }

  function renderFieldList(container, obj) {
    for (const k of Object.keys(obj || {})) {
      if (SKIP_FIELDS.has(k)) continue;
      container.append(h('div', { class: 'diff' }, [h('span', { class: 'diff-field', text: `${FIELD_LABELS[k] || k} ` }), h('span', { class: 'diff-to', text: fmtVal(obj[k]) })]));
    }
  }

  function renderPeopleList() {
    if (!refs) return;
    const box = refs.peopleBox;
    box.textContent = '';
    refs.peopleCount.textContent = people.length ? `(${people.length})` : '';
    if (!people.length) { box.append(h('p', { class: 'muted', text: 'No people yet.' })); return; }

    const filterInput = h('input', { type: 'text', id: 'people-filter', placeholder: 'Filter by name…', autocomplete: 'off' });
    const listEl = h('div', { class: 'people-list' });
    for (const p of people.slice().sort((a, b) => pName(a).localeCompare(pName(b)))) {
      const years = personYears(p);
      const editBtn = h('button', { type: 'button', class: 'btn btn-ghost', 'data-edit': p.id, text: 'Edit' });
      editBtn.addEventListener('click', () => openPersonEdit(p.id));
      listEl.append(h('div', { class: 'people-row', 'data-search': `${p.name_en || ''} ${p.name_hi || ''}`.toLowerCase() }, [
        h('div', { class: 'people-row-main' }, [h('span', { class: 'people-name', text: pName(p) }), years ? h('span', { class: 'muted', text: years }) : null]),
        editBtn,
      ]));
    }
    filterInput.addEventListener('input', () => {
      const q = filterInput.value.trim().toLowerCase();
      listEl.querySelectorAll('.people-row').forEach((row) => { row.hidden = Boolean(q && !(row.getAttribute('data-search') || '').includes(q)); });
    });
    box.append(filterInput, listEl);
  }

  function buildPersonField(person, [k, type, extra]) {
    const labelText = FIELD_LABELS[k] || k;
    const id = `pe-${k}`;
    if (type === 'checkbox') {
      const input = h('input', { type: 'checkbox', id });
      input.checked = person[k] === true;
      return { input, node: h('label', { class: 'switch' }, [h('span', { text: labelText }), input]) };
    }
    if (type === 'select') {
      const input = h('select', { id });
      for (const o of extra) { const opt = h('option', { value: o, text: o || '—' }); if ((person[k] || '') === o) opt.selected = true; input.append(opt); }
      input.value = person[k] || '';
      return { input, node: h('label', {}, [labelText, input]) };
    }
    if (type === 'textarea') {
      const input = h('textarea', { id, rows: '3' });
      input.value = person[k] == null ? '' : String(person[k]);
      return { input, node: h('label', {}, [labelText, input]) };
    }
    const input = h('input', { type, id, class: extra ? 'devanagari-text' : undefined });
    input.value = person[k] == null ? '' : String(person[k]);
    const chips = (k === 'name_en' || k === 'spouse_en') ? h('div', { class: 'chip-row' }) : null;
    return { input, node: h('label', {}, [labelText, input, chips]) };
  }

  function openPersonEdit(id) {
    if (!refs) return;
    const person = people.find((p) => p.id === id);
    if (!person) { reloadPeople(); return; }
    const box = refs.peopleBox;
    box.textContent = '';

    const backBtn = h('button', { type: 'button', class: 'btn btn-ghost', text: '← Back' });
    backBtn.addEventListener('click', renderPeopleList);
    const grid = h('div', { class: 'pe-grid' });
    const controls = {};
    for (const def of PERSON_EDIT_FIELDS) {
      const built = buildPersonField(person, def);
      controls[def[0]] = built.input;
      grid.append(built.node);
    }

    const saveBtn = h('button', { type: 'submit', class: 'btn', text: 'Save changes' });
    const delBtn = h('button', { type: 'button', class: 'btn btn-danger', text: 'Delete' });
    const errEl = h('div', { class: 'form-error', id: 'pe-error', hidden: true });
    const okEl = h('div', { class: 'form-ok', id: 'pe-ok', hidden: true });

    delBtn.addEventListener('click', async () => {
      if (win && typeof win.confirm === 'function' && !win.confirm(`Delete ${pName(person)}? This also removes their family links.`)) return;
      setMsg(errEl, '');
      try {
        await withBusy(delBtn, 'Deleting…', async () => {
          await client.deletePerson(id);
          await reloadPeople(); await reloadHistory();
          if (onDataMutated) await onDataMutated();
        });
      } catch (err) { if (!onUnauthorized(err)) setMsg(errEl, err.message); }
    });

    const form = h('form', { id: 'people-edit-form', novalidate: 'true' }, [
      h('div', { class: 'pe-head' }, [backBtn, h('span', { class: 'pe-title', text: pName(person) })]),
      grid, h('div', { class: 'pe-actions' }, [saveBtn, delBtn]), errEl, okEl,
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setMsg(errEl, ''); setMsg(okEl, '');
      const data = {};
      for (const [k, type] of PERSON_EDIT_FIELDS) {
        const el = controls[k];
        if (type === 'checkbox') data[k] = el.checked;
        else if (type === 'number') data[k] = el.value === '' ? null : parseInt(el.value, 10);
        else { const v = (el.value || '').trim(); data[k] = v === '' ? null : v; }
      }
      if (!data.name_en) { setMsg(errEl, 'Name (English) is required.'); return; }
      const diff = changedKeys(person, data);
      if (Object.keys(diff).length === 0) { setMsg(okEl, 'No changes to save.'); return; }
      try {
        await withBusy(saveBtn, 'Saving…', async () => {
          await client.updatePerson(id, diff);
          await reloadPeople(); await reloadHistory();
          if (onDataMutated) await onDataMutated();
        });
      } catch (err) { if (!onUnauthorized(err)) setMsg(errEl, err.message); }
    });

    box.append(form);
    if (canTranslit()) {
      attachTransliterate(controls.name_en, controls.name_hi, { isMock: client.isMock, client });
      attachTransliterate(controls.spouse_en, controls.spouse_hi, { isMock: client.isMock, client });
    }
  }

  async function reloadPeople() {
    if (!refs) return [];
    try { people = await client.listPersons(); }
    catch (err) {
      if (!onUnauthorized(err)) { refs.peopleBox.textContent = ''; refs.peopleBox.append(h('div', { class: 'form-error', text: err.message })); }
      return [];
    }
    renderPeopleList();
    if (onPeopleUpdated) onPeopleUpdated(people);
    return people;
  }

  async function reloadQueue() {
    if (!refs) return;
    const box = refs.queueBox;
    let rows = [];
    try { rows = await client.listChanges('pending'); }
    catch (err) { if (!onUnauthorized(err)) { box.textContent = ''; box.append(h('div', { class: 'form-error', text: err.message })); } return; }
    refs.queueCount.textContent = rows.length ? `(${rows.length})` : '';
    box.textContent = '';
    if (!rows.length) { box.append(h('p', { class: 'muted', text: 'No pending edits.' })); return; }

    const personMap = Object.fromEntries(people.map((p) => [p.id, p]));
    for (const r of rows) {
      const detail = h('div', { class: 'q-diff' });
      const payload = r.payload || {};
      if (r.entity === 'person' && r.op_type === 'update' && personMap[r.target_id]) {
        if (!renderDiffNodes(detail, personMap[r.target_id], payload)) detail.append(h('p', { class: 'muted', text: 'No field changes.' }));
      } else if (r.entity === 'person' && r.op_type === 'delete') {
        if (personMap[r.target_id]) detail.append(h('p', { class: 'muted', text: pName(personMap[r.target_id]) }));
      } else if (r.entity === 'person' || r.entity === 'tree') renderFieldList(detail, payload);

      const rawArea = h('textarea', { class: 'q-payload', rows: '5', spellcheck: 'false' });
      rawArea.value = JSON.stringify(payload, null, 2);
      const errEl = h('div', { class: 'form-error q-error', hidden: true });
      const approveBtn = h('button', { type: 'button', class: 'btn', text: 'Approve' });
      const editBtn = h('button', { type: 'button', class: 'btn btn-ghost', text: 'Edit & approve' });
      const rejectBtn = h('button', { type: 'button', class: 'btn btn-danger', text: 'Reject' });
      const btns = [approveBtn, editBtn, rejectBtn];
      const runAct = async (btn, busy, fn) => {
        setMsg(errEl, ''); btns.forEach((b) => { b.disabled = true; });
        try {
          await withBusy(btn, busy, async () => {
            await fn(); await reloadQueue(); await reloadPeople(); await reloadHistory();
            if (onDataMutated) await onDataMutated();
          });
        } catch (err) { if (!onUnauthorized(err)) { setMsg(errEl, err.message); btns.forEach((b) => { b.disabled = false; }); } }
      };
      approveBtn.addEventListener('click', () => runAct(approveBtn, 'Approving…', () => client.approve(r.id)));
      editBtn.addEventListener('click', () => runAct(editBtn, 'Saving…', async () => {
        let parsed;
        try { parsed = JSON.parse(rawArea.value); } catch { throw new Error('Payload is not valid JSON.'); }
        await client.approve(r.id, parsed);
      }));
      rejectBtn.addEventListener('click', () => runAct(rejectBtn, 'Rejecting…', () => client.reject(r.id)));

      box.append(h('div', { class: 'q-card', 'data-id': r.id }, [
        h('div', { class: 'q-title', text: describePending(r, personMap) }),
        h('div', { class: 'muted', text: `submitted ${fmtDate(r.submitted_at)}` }),
        r.submitter_note ? h('div', { class: 'muted', text: `Note: ${r.submitter_note}` }) : null,
        detail.children.length ? detail : null,
        h('details', { class: 'q-raw' }, [h('summary', { text: 'Edit raw payload' }), rawArea]),
        h('div', { class: 'q-actions' }, [approveBtn, editBtn, rejectBtn]),
        errEl,
      ]));
    }
  }

  async function reloadHistory() {
    if (!refs) return;
    const box = refs.historyBox;
    let applied = []; let reverted = [];
    try { [applied, reverted] = await Promise.all([client.listChanges('applied'), client.listChanges('reverted')]); }
    catch (err) { if (!onUnauthorized(err)) { box.textContent = ''; box.append(h('div', { class: 'form-error', text: err.message })); } return; }
    const rows = applied.concat(reverted).sort((a, b) => new Date(b.resolved_at || 0) - new Date(a.resolved_at || 0));
    box.textContent = '';
    if (!rows.length) { box.append(h('p', { class: 'muted', text: 'No history yet.' })); return; }

    for (const r of rows) {
      const info = describeResolved(r);
      const isRev = r.status === 'reverted';
      const detail = h('div', { class: 'h-card-detail' });
      renderDiffNodes(detail, info.before, info.after);
      const foot = h('div', { class: 'h-card-foot' }, [h('span', { class: 'muted', text: fmtDate(r.resolved_at) })]);
      const errEl = h('div', { class: 'form-error', hidden: true });
      if (r.status === 'applied') {
        const revBtn = h('button', { type: 'button', class: 'btn btn-ghost', 'data-revert': r.id, text: 'Revert' });
        revBtn.addEventListener('click', async () => {
          if (win && typeof win.confirm === 'function' && !win.confirm('Revert this change? This applies the inverse and logs it.')) return;
          setMsg(errEl, '');
          try {
            await withBusy(revBtn, 'Reverting…', async () => {
              await client.revert(r.id); await reloadHistory(); await reloadQueue(); await reloadPeople();
              if (onDataMutated) await onDataMutated();
            });
          } catch (err) { if (!onUnauthorized(err)) setMsg(errEl, err.message); }
        });
        foot.append(revBtn);
      }
      box.append(h('div', { class: isRev ? 'h-card h-card--reverted' : 'h-card' }, [
        h('div', { class: 'h-card-head' }, [h('span', { class: 'h-card-title', text: info.action }), isRev ? h('span', { class: 'badge', text: 'reverted' }) : null]),
        detail.children.length ? detail : null, foot, errEl,
      ]));
    }
  }

  function buildCards() {
    const peopleCount = h('span', { class: 'count', id: 'people-count' });
    const peopleBox = h('div', { id: 'people-box' }, [h('p', { class: 'muted', text: 'Loading…' })]);
    const queueCount = h('span', { class: 'count', id: 'queue-count' });
    const queueBox = h('div', { id: 'queue-box' }, [h('p', { class: 'muted', text: 'Loading…' })]);
    const historyBox = h('div', { id: 'history-box' }, [h('p', { class: 'muted', text: 'Loading…' })]);
    refs = { peopleCount, peopleBox, queueCount, queueBox, historyBox };
    return [
      h('section', { class: 'admin-card admin-wide', id: 'people-card' }, [h('h2', {}, ['People ', peopleCount]), peopleBox]),
      h('section', { class: 'admin-card admin-wide', id: 'queue-card' }, [h('h2', {}, ['Pending edits ', queueCount]), queueBox]),
      h('section', { class: 'admin-card admin-wide', id: 'history-card' }, [h('h2', { text: 'History' }), historyBox]),
    ];
  }

  return { buildCards, reloadPeople, reloadQueue, reloadHistory, getPeople: () => people };
}
