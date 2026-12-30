// Companion ES module for Village-Admin Structured Moderation Queue and Attributed
// Paginated History, coordinating with village-admin-people.js. Zero raw HTML injection.

import {
  FIELD_LABELS,
  SKIP_FIELDS,
  fmtVal,
  pName,
  changedKeys,
  validatePersonData,
  buildParentSelect,
  buildPersonFields,
  readPersonFields,
  createPeopleController,
} from './village-admin-people.js';

const PAGE_SIZE = 20;
const HISTORY_TABS = [['all', 'All'], ['applied', 'Applied'], ['reverted', 'Reverted'], ['rejected', 'Rejected']];

const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

function historyBadge(row) {
  if (row.status === 'rejected') return { text: 'Rejected', cls: 'badge badge-off' };
  if (row.status === 'reverted') return { text: 'Reverted', cls: 'badge badge-off' };
  if (row.payload && row.payload.reverted_change_id) return { text: 'Revert', cls: 'badge badge-warn' };
  if (row.client_token) return { text: 'Approved public', cls: 'badge badge-on' };
  if (row.resolved_by_username || row.resolved_by) return { text: 'Admin edit', cls: 'badge' };
  return { text: 'Public edit', cls: 'badge badge-on' };
}

function describePending(row, byId) {
  const p = row.payload || {};
  const cur = byId && byId[row.target_id];
  if (row.entity === 'person') {
    if (row.op_type === 'create') return `Add person: ${p.name_en || '(unnamed)'}`;
    if (row.op_type === 'update') return `Edit person: ${cur ? pName(cur) : (p.name_en || '…')}`;
    if (row.op_type === 'delete') return `Remove person${cur ? `: ${pName(cur)}` : ''}`;
  }
  if (row.entity === 'relationship') return row.op_type === 'delete' ? 'Remove family link' : 'Add family link';
  return row.entity === 'tree' ? 'Update village settings' : `${row.op_type} ${row.entity}`;
}

function describeResolved(row, byId) {
  if (row.status === 'rejected') return { action: `Rejected: ${describePending(row, byId)}` };
  const { op_type, entity, before_snapshot: before, after_snapshot: after } = row;
  const isRevertAudit = Boolean(row.payload && row.payload.reverted_change_id);
  const verb = (a, r) => (isRevertAudit ? r : a);
  if (entity === 'person') {
    if (op_type === 'create') return { action: `${verb('Added', 'Restored')} person: ${pName((after && after.person) || after)}` };
    if (op_type === 'delete') return { action: `${verb('Removed', 'Reverted creation of')} person: ${pName((before && before.person) || before)}` };
    return { action: `${verb('Edited', 'Reverted edit to')} person: ${pName(after || before)}`, before, after };
  }
  if (entity === 'relationship') return { action: op_type === 'delete' ? 'Removed a family link' : 'Added a family link' };
  if (entity === 'tree' || entity === 'settings') return { action: 'Updated village settings', before, after };
  if (entity === 'lineage') return { action: 'Updated ancestor lineage' };
  return { action: `${op_type} ${entity}` };
}

export function createCurationController({ doc, win, client, h, setMsg, withBusy, onUnauthorized, onPeopleUpdated, onDataMutated }) {
  let queueRows = [];
  let editingQueueId = null;
  let historyTab = 'all';
  let historyRows = [];
  let historyCursors = { applied: null, reverted: null, rejected: null };
  let refs = null;

  const peopleCtrl = createPeopleController({
    doc, win, client, h, setMsg, withBusy, onUnauthorized, onPeopleUpdated,
    onSyncAfterMutation: () => syncAfterMutation(),
  });

  const fetchPage = async (status, opts = {}) => {
    if (typeof client.listChangesPage === 'function') return client.listChangesPage(status, opts);
    const items = await client.listChanges(status);
    return { items: Array.isArray(items) ? items : [], next_cursor: null };
  };

  async function syncAfterMutation() {
    await peopleCtrl.reloadPeople();
    await reloadHistory();
    if (onDataMutated) await onDataMutated();
  }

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

  function renderFieldList(container, obj, byId) {
    for (const k of Object.keys(obj || {})) {
      if (SKIP_FIELDS.has(k)) continue;
      const val = (k === 'parent_id' || k === 'child_id') && byId[obj[k]] ? pName(byId[obj[k]]) : fmtVal(obj[k]);
      container.append(h('div', { class: 'diff' }, [
        h('span', { class: 'diff-field', text: `${FIELD_LABELS[k] || k} ` }),
        h('span', { class: 'diff-to', text: val }),
      ]));
    }
  }

  function buildQueueEditForm(r, onSubmitPayload) {
    const { people, treeMeta, graph } = peopleCtrl.getState();
    const payload = r.payload || {};
    const errEl = h('div', { class: 'form-error', hidden: true });
    const submitBtn = h('button', { type: 'submit', class: 'btn', text: 'Approve with edits' });
    const cancelBtn = h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel' });
    cancelBtn.addEventListener('click', () => { editingQueueId = null; renderQueueList(); });
    let bodyNode; let getPayload;

    if (r.entity === 'person') {
      const isCreate = r.op_type === 'create';
      const before = (!isCreate && graph.byId[r.target_id]) ? graph.byId[r.target_id] : {};
      const built = buildPersonFields(
        h,
        { doc, client, people },
        { gender: 'M', deceased: false, spouse_deceased: false, ...before, ...payload },
        { includeParent: isCreate, parentId: payload.parent_id || '' },
      );
      bodyNode = built.grid;
      getPayload = () => {
        const data = readPersonFields(built.controls, { includeParent: isCreate });
        const err = validatePersonData(data);
        if (err) return { err };
        if (isCreate) return { value: data };
        const diff = changedKeys(before, data);
        return Object.keys(diff).length ? { value: diff } : { err: 'No changes to approve.' };
      };
    } else if (r.entity === 'tree') {
      const merged = { ...treeMeta, ...payload };
      const enIn = h('input', { type: 'text', name: 'title_en', value: merged.title_en || '' });
      const hiIn = h('input', { type: 'text', name: 'title_hi', class: 'devanagari-text', value: merged.title_hi || '' });
      const eraIn = h('input', { type: 'text', name: 'ancestor_era_caption', value: merged.ancestor_era_caption || '' });
      bodyNode = h('div', { class: 'pe-grid' }, [h('label', {}, ['Title (English)', enIn]), h('label', {}, ['Title (Hindi)', hiIn]), h('label', {}, ['Era caption', eraIn])]);
      getPayload = () => {
        const title_en = enIn.value.trim();
        if (!title_en) return { err: 'English title is required.' };
        return { value: { title_en, title_hi: hiIn.value.trim() || null, ancestor_era_caption: eraIn.value.trim() || null } };
      };
    } else {
      const pSel = buildParentSelect(h, people, { name: 'parent_id', value: payload.parent_id || '' });
      const cSel = buildParentSelect(h, people, { name: 'child_id', value: payload.child_id || '' });
      bodyNode = h('div', { class: 'pe-grid' }, [h('label', {}, ['Parent', pSel]), h('label', {}, ['Child', cSel])]);
      getPayload = () => (!pSel.value || !cSel.value || pSel.value === cSel.value ? { err: 'Pick two distinct people.' } : { value: { parent_id: pSel.value, child_id: cSel.value } });
    }

    const form = h('form', { class: 'q-edit-form', novalidate: 'true' }, [bodyNode, h('div', { class: 'q-actions' }, [submitBtn, cancelBtn]), errEl]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); setMsg(errEl, '');
      const res = getPayload();
      if (res.err) { setMsg(errEl, res.err); return; }
      await onSubmitPayload(submitBtn, errEl, res.value);
    });
    return form;
  }

  function renderQueueList() {
    if (!refs) return;
    const { graph } = peopleCtrl.getState();
    const box = refs.queueBox;
    refs.queueCount.textContent = queueRows.length ? `(${queueRows.length})` : '';
    box.textContent = '';
    if (!queueRows.length) { box.append(h('p', { class: 'muted', text: 'No pending edits.' })); return; }

    for (const r of queueRows) {
      const detail = h('div', { class: 'q-diff' });
      const payload = r.payload || {};
      if (r.entity === 'person' && r.op_type === 'update' && graph.byId[r.target_id]) {
        if (!renderDiffNodes(detail, graph.byId[r.target_id], payload)) detail.append(h('p', { class: 'muted', text: 'No field changes.' }));
      } else if (r.entity === 'person' && r.op_type === 'delete') {
        if (graph.byId[r.target_id]) detail.append(h('p', { class: 'muted', text: pName(graph.byId[r.target_id]) }));
      } else if (r.entity === 'person' || r.entity === 'tree' || r.entity === 'relationship') {
        renderFieldList(detail, payload, graph.byId);
      }

      const errEl = h('div', { class: 'form-error q-error', hidden: true });
      const approveBtn = h('button', { type: 'button', class: 'btn', text: 'Approve' });
      const editBtn = r.op_type !== 'delete'
        ? h('button', { type: 'button', class: 'btn btn-ghost', 'data-q-edit': r.id, text: editingQueueId === r.id ? 'Close editor' : 'Edit & approve' })
        : null;
      const rejectBtn = h('button', { type: 'button', class: 'btn btn-danger', text: 'Reject' });
      const btns = [approveBtn, editBtn, rejectBtn].filter(Boolean);
      const runAct = async (btn, busy, errTarget, fn) => {
        setMsg(errTarget, ''); btns.forEach((b) => { b.disabled = true; });
        try {
          await withBusy(btn, busy, async () => {
            await fn(); editingQueueId = null; await reloadQueue(); await syncAfterMutation();
          });
        } catch (err) { if (!onUnauthorized(err)) { setMsg(errTarget, err.message); btns.forEach((b) => { b.disabled = false; }); } }
      };
      approveBtn.addEventListener('click', () => runAct(approveBtn, 'Approving…', errEl, () => client.approve(r.id)));
      if (editBtn) editBtn.addEventListener('click', () => { editingQueueId = editingQueueId === r.id ? null : r.id; renderQueueList(); });
      rejectBtn.addEventListener('click', () => runAct(rejectBtn, 'Rejecting…', errEl, () => client.reject(r.id)));

      box.append(h('div', { class: 'q-card', 'data-id': r.id }, [
        h('div', { class: 'q-title', text: describePending(r, graph.byId) }),
        h('div', { class: 'muted', text: `submitted ${fmtDate(r.submitted_at)}` }),
        r.submitter_note ? h('div', { class: 'muted', text: `Note: ${r.submitter_note}` }) : null,
        detail.children.length ? detail : null,
        h('div', { class: 'q-actions' }, btns),
        editingQueueId === r.id ? buildQueueEditForm(r, (btn, fErr, val) => runAct(btn, 'Saving…', fErr, () => client.approve(r.id, val))) : null,
        errEl,
      ]));
    }
  }

  async function reloadQueue() {
    if (!refs) return;
    try { queueRows = (await fetchPage('pending', { limit: 50 })).items || []; }
    catch (err) { if (!onUnauthorized(err)) { refs.queueBox.textContent = ''; refs.queueBox.append(h('div', { class: 'form-error', text: err.message })); } return; }
    renderQueueList();
  }

  const activeStatuses = () => (historyTab === 'all' ? ['applied', 'reverted'] : [historyTab]);
  const hasMoreHistory = () => activeStatuses().some((s) => Boolean(historyCursors[s]));

  function mergeHistoryRows(incoming) {
    const byId = new Map(historyRows.map((r) => [r.id, r]));
    for (const r of incoming) byId.set(r.id, r);
    historyRows = Array.from(byId.values()).sort((a, b) => new Date(b.resolved_at || b.submitted_at || 0) - new Date(a.resolved_at || a.submitted_at || 0));
  }

  function renderHistoryList() {
    if (!refs) return;
    const { graph } = peopleCtrl.getState();
    const box = refs.historyBox;
    box.textContent = '';
    const tabs = h('div', { class: 'h-tabs', id: 'history-tabs', role: 'tablist' }, HISTORY_TABS.map(([key, label]) =>
      h('button', { type: 'button', role: 'tab', class: historyTab === key ? 'h-tab h-tab--active' : 'h-tab', 'aria-selected': historyTab === key ? 'true' : 'false', 'data-history-tab': key, text: label })
    ));
    box.append(tabs);
    if (!historyRows.length) { box.append(h('p', { class: 'muted', text: historyTab === 'rejected' ? 'No rejected edits.' : 'No history yet.' })); return; }

    const listEl = h('div', { class: 'h-list', id: 'history-list' });
    for (const r of historyRows) {
      const info = describeResolved(r, graph.byId);
      const badge = historyBadge(r);
      const detail = h('div', { class: 'h-card-detail' });
      if (r.status === 'rejected') renderFieldList(detail, r.payload || {}, graph.byId);
      else renderDiffNodes(detail, info.before, info.after);
      const who = r.resolved_by_username ? `by ${r.resolved_by_username}` : (r.resolved_by ? 'by admin' : 'unmoderated public');
      const meta = [fmtDate(r.resolved_at || r.submitted_at), who].filter(Boolean).join(' · ');
      const foot = h('div', { class: 'h-card-foot' }, [h('span', { class: 'muted', text: meta })]);
      if (r.status === 'applied') foot.append(h('button', { type: 'button', class: 'btn btn-ghost', 'data-revert': r.id, text: 'Revert' }));
      listEl.append(h('div', { class: r.status === 'reverted' ? 'h-card h-card--reverted' : 'h-card', 'data-hid': r.id }, [
        h('div', { class: 'h-card-head' }, [h('span', { class: 'h-card-title', text: info.action }), h('span', { class: badge.cls, text: badge.text })]),
        detail.children.length ? detail : null, foot, h('div', { class: 'form-error h-err', hidden: true }),
      ]));
    }
    box.append(listEl);
    if (hasMoreHistory()) box.append(h('div', { class: 'h-more-wrap' }, [h('button', { type: 'button', class: 'btn btn-ghost', id: 'history-load-more', text: 'Load more' })]));
  }

  async function loadHistoryPages(reset) {
    if (!refs) return;
    const statuses = activeStatuses();
    if (reset) { historyRows = []; historyCursors = { applied: null, reverted: null, rejected: null }; }
    const targets = reset ? statuses : statuses.filter((s) => Boolean(historyCursors[s]));
    if (!targets.length) return;
    const pages = await Promise.all(targets.map((s) => fetchPage(s, { limit: PAGE_SIZE, ...(reset ? {} : { cursor: historyCursors[s] }) })));
    const incoming = [];
    targets.forEach((s, idx) => { historyCursors[s] = pages[idx].next_cursor || null; incoming.push(...(pages[idx].items || [])); });
    mergeHistoryRows(incoming);
    renderHistoryList();
  }

  async function reloadHistory() {
    if (!refs) return;
    try { await loadHistoryPages(true); }
    catch (err) { if (!onUnauthorized(err)) { refs.historyBox.textContent = ''; refs.historyBox.append(h('div', { class: 'form-error', text: err.message })); } }
  }

  function buildCards() {
    const queueCount = h('span', { class: 'count', id: 'queue-count' });
    const queueBox = h('div', { id: 'queue-box' }, [h('p', { class: 'muted', text: 'Loading…' })]);
    const historyBox = h('div', { id: 'history-box' }, [h('p', { class: 'muted', text: 'Loading…' })]);
    historyBox.addEventListener('click', async (e) => {
      const tabBtn = e.target?.closest ? e.target.closest('[data-history-tab]') : null;
      if (tabBtn) { const next = tabBtn.getAttribute('data-history-tab'); if (next !== historyTab) { historyTab = next; await reloadHistory(); } return; }
      const moreBtn = e.target?.closest ? e.target.closest('#history-load-more') : null;
      if (moreBtn) { try { await withBusy(moreBtn, 'Loading…', () => loadHistoryPages(false)); } catch (err) { if (!onUnauthorized(err)) historyBox.append(h('div', { class: 'form-error', text: err.message })); } return; }
      const revBtn = e.target?.closest ? e.target.closest('[data-revert]') : null;
      if (!revBtn) return;
      if (win?.confirm && !win.confirm('Revert this change? This applies the inverse and logs it.')) return;
      const card = revBtn.closest('.h-card');
      const errEl = card ? card.querySelector('.h-err') : null;
      setMsg(errEl, '');
      try { await withBusy(revBtn, 'Reverting…', async () => { await client.revert(revBtn.getAttribute('data-revert')); await reloadQueue(); await syncAfterMutation(); }); }
      catch (err) { if (!onUnauthorized(err)) setMsg(errEl, err.message); }
    });
    refs = { queueCount, queueBox, historyBox };
    return [
      peopleCtrl.buildCard(),
      h('section', { class: 'admin-card admin-wide', id: 'queue-card' }, [h('h2', {}, ['Pending edits ', queueCount]), queueBox]),
      h('section', { class: 'admin-card admin-wide', id: 'history-card' }, [h('h2', { text: 'History' }), historyBox]),
    ];
  }

  return {
    buildCards,
    reloadPeople: () => peopleCtrl.reloadPeople(),
    reloadQueue,
    reloadHistory,
    getPeople: () => peopleCtrl.getState().people,
  };
}
