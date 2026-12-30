// Native ES-module entry point for the family tree view (`/:slug` and `/mock`).

import { getState, setState, subscribe } from './store.js';
import { createVillageClient, detectVillageSlug } from './clients/index.js';
import { createOverlay } from './overlay.js';
import { showViewGate, hideViewGate, promptEditUnlock } from './passcode-gate.js';
import { initSidebar, closeSidebar, applyAdminTier } from './sidebar.js';
import { initBottomSheet, closeBottomSheet } from './bottom-sheet.js';

let serverBase = { tree: null, persons: [], relationships: [] };
let activeClient = null;
let activeOverlay = null;

const escapeCss = (v) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(v)) : String(v).replace(/([^\w-])/g, '\\$1'));

function makeEl(tag, className, text, attrs) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  if (attrs) Object.assign(el, attrs);
  return el;
}

function clampPopover(el, anchorRect, alignRight = false) {
  const vw = window.innerWidth || document.documentElement?.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement?.clientHeight || 768;
  const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : {};
  const w = el.offsetWidth || rect.width || 260;
  const h = el.offsetHeight || rect.height || 200;
  const rawLeft = anchorRect ? (alignRight ? anchorRect.right - w : anchorRect.left) : (vw - w - 8);
  const rawTop = anchorRect ? anchorRect.bottom + 6 : 56;
  el.style.left = `${Math.max(8, Math.min(rawLeft, vw - w - 8))}px`;
  el.style.top = `${Math.max(8, Math.min(rawTop, vh - h - 8))}px`;
}

function handleStateRender(next, prev) {
  if (next.tree === prev.tree && next.persons === prev.persons && next.relationships === prev.relationships && next.lang === prev.lang) return;
  window.renderTree?.(next);
  window.__reapplyScale?.();
  window.updateMinimap?.();
}

export function refreshWithOverlay() {
  const merged = activeOverlay ? activeOverlay.applyOverlay(serverBase) : serverBase;
  setState({ tree: merged.tree, persons: merged.persons, relationships: merged.relationships });
}

export function editTitle() {
  const st = getState();
  if (st.locked || !st.tree || typeof document === 'undefined' || !document.body) return;
  const hi = st.lang === 'hi';
  const field = hi ? 'title_hi' : 'title_en';

  let dlg = document.getElementById('title-edit-dialog');
  if (!dlg) { dlg = makeEl('dialog', 'passcode-dialog', undefined, { id: 'title-edit-dialog' }); document.body.appendChild(dlg); }
  dlg.textContent = '';

  const label = `Edit Tree Title (${hi ? 'Hindi' : 'English'})`;
  const form = makeEl('form', 'passcode-form');
  const input = makeEl('input', hi ? 'passcode-input devanagari' : 'passcode-input', undefined, { type: 'text', id: 'title-edit-input', maxLength: 120, value: st.tree[field] || '' });
  input.setAttribute('aria-label', label);
  const errEl = makeEl('div', 'form-error', undefined, { hidden: true });
  const cancelBtn = makeEl('button', 'btn-secondary', 'Cancel', { type: 'button' });
  const saveBtn = makeEl('button', 'btn-primary', 'Save', { type: 'submit' });
  cancelBtn.addEventListener('click', () => dlg.close());
  const actions = makeEl('div', 'dialog-actions');
  actions.append(cancelBtn, saveBtn);
  form.append(input, errEl, actions);
  dlg.append(makeEl('h3', '', label), form);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nv = input.value.trim();
    if (field === 'title_en' && !nv) { errEl.textContent = 'English title is required.'; errEl.hidden = false; return; }
    if (nv === (st.tree[field] || '').trim()) { dlg.close(); return; }
    errEl.hidden = true;
    saveBtn.disabled = true;
    try {
      const r = await window.mutate.updateTitle(field, nv);
      if (r && !r.pending && !r.noop && r.tree) setState({ tree: r.tree });
      dlg.close();
    } catch (err) { errEl.textContent = err?.message || 'Title update failed.'; errEl.hidden = false; }
    finally { saveBtn.disabled = false; }
  });
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.show?.();
  input.focus();
}

async function loadModerationState(client) {
  const moderation = { enabled: false, admin: false, showYearsDeceased: false, showBirthYearLiving: false };
  try {
    const s = await client.getSettings();
    moderation.enabled = s.moderation_enabled === true;
    moderation.showYearsDeceased = s.show_years_deceased === true;
    moderation.showBirthYearLiving = s.show_birth_year_living === true;
  } catch (err) { console.warn('Settings load failed; moderation defaults OFF:', err.message); }
  try { moderation.admin = (await client.authStatus()).is_village_admin === true; } catch { moderation.admin = false; }
  setState({ moderation: Object.freeze(moderation) });
  applyAdminTier(moderation);
  return moderation;
}

const toggleEmptyHint = (v) => { const h = document.getElementById('empty-hint'); if (h) h.style.display = v ? '' : 'none'; };

function focusPerson(nameEn) {
  setTimeout(() => {
    const node = nameEn
      ? document.querySelector(`.node[data-name-en="${escapeCss(nameEn)}"]`)
      : (document.querySelector('.node[data-focal="true"]') || document.querySelector('.node'));
    if (typeof window.__fitInitialView === 'function') window.__fitInitialView(node);
    else window.__scrollNodeIntoView?.(node, false);
  }, 150);
}

export function focusOnPerson(id) {
  const node = document.querySelector(`.node[data-id="${escapeCss(id)}"]`);
  if (!node) return;
  window.__scrollNodeIntoView?.(node, true);
  node.classList.add('search-hit');
  setTimeout(() => node.classList.remove('search-hit'), 2500);
}

async function loadTreeData(client) {
  await loadModerationState(client);
  try {
    const data = await client.getTree();
    serverBase = { tree: data.tree, persons: data.persons, relationships: data.relationships };
    refreshWithOverlay();
    toggleEmptyHint(data.persons.length === 0);
    if (data.persons.length > 0) focusPerson();
    if (activeOverlay && (await activeOverlay.reconcile(client))) refreshWithOverlay();
  } catch (err) { console.error('Failed to load tree:', err.message); toggleEmptyHint(true); }
}

function renderDemoBanner(client) {
  const banner = document.getElementById('demo-banner');
  if (!banner) return;
  if (!client.isMock) { banner.hidden = true; return; }
  banner.textContent = '';
  const actions = makeEl('div', 'demo-banner-actions');
  const adminLink = makeEl('a', 'demo-banner-link', 'Open Demo Admin', { href: '/mock/admin' });
  const resetBtn = makeEl('button', 'demo-banner-btn', 'Reset Demo', { type: 'button', id: 'btn-reset-demo' });
  resetBtn.addEventListener('click', async () => {
    resetBtn.disabled = true;
    try {
      const fresh = await client.resetDemo();
      activeOverlay?.clear();
      serverBase = { tree: fresh.tree, persons: fresh.persons, relationships: fresh.relationships };
      await loadModerationState(client); refreshWithOverlay(); focusPerson();
      activeOverlay?.toast('Demo reset to initial family');
    } catch (err) { console.error('Demo reset failed:', err.message); }
    finally { resetBtn.disabled = false; }
  });
  actions.append(adminLink, resetBtn);
  banner.append(makeEl('span', 'demo-banner-text', 'Demo mode · changes stay in your browser'), actions);
  banner.hidden = false;
}

function applyLock(locked) {
  setState({ locked });
  document.body.classList.toggle('locked', locked);
  closeBottomSheet();
  const btn = document.getElementById('btn-lock');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(locked));
  btn.title = locked ? 'Locked — click to enable editing' : 'Editing — click to lock';
  btn.textContent = '';
  const icon = document.createElement('i');
  icon.setAttribute('data-lucide', locked ? 'lock' : 'lock-open');
  btn.append(icon, makeEl('span', '', locked ? 'Locked' : 'Editing', { id: 'lock-label' }));
  window.lucide?.createIcons?.(btn);
}

function wireLock(client) {
  const btn = document.getElementById('btn-lock');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const st = getState();
    if (!st.locked) { applyLock(true); return; }
    const gate = st.gate || {};
    if (gate.locked === 'edit' && !gate.edit_unlocked && !gate.is_admin) {
      const ok = await promptEditUnlock({
        onUnlock: async (passcode) => {
          await client.unlock(passcode);
          setState({ gate: Object.freeze(await client.getGate()) });
          await loadModerationState(client);
        },
      });
      if (!ok) return;
    }
    applyLock(false); applyAdminTier();
  });
  applyLock(true);
}

function buildSearchHint(person, personMap, parentOf) {
  const parts = [];
  if (person.spouse_en || person.spouse_hi) parts.push(`Spouse: ${person.spouse_en || person.spouse_hi}`);
  const parent = parentOf[person.id] ? personMap[parentOf[person.id]] : null;
  if (parent) parts.push(`Child of ${parent.name_en || parent.name_hi}`);
  return parts.join(' · ');
}

export function wireSearch({ onSelect = focusOnPerson } = {}) {
  const toolbar = document.getElementById('toolbar');
  const wrap = document.getElementById('search-wrap');
  const input = document.getElementById('search-input');
  const results = document.getElementById('search-results');
  const clearBtn = document.getElementById('btn-search-clear');
  const toggleBtn = document.getElementById('btn-search-toggle');
  if (!input || !results) return;

  let activeIdx = -1;
  const setExpanded = (on) => {
    toolbar?.classList.toggle('search-expanded', on);
    toggleBtn?.setAttribute('aria-expanded', String(on));
    if (clearBtn) clearBtn.hidden = !(on || input.value.length > 0);
  };
  const close = () => { results.hidden = true; results.textContent = ''; input.setAttribute('aria-expanded', 'false'); activeIdx = -1; };
  const syncActive = () => results.querySelectorAll('.search-item').forEach((item, idx) => {
    item.classList.toggle('active', idx === activeIdx);
    item.setAttribute('aria-selected', String(idx === activeIdx));
  });
  const clampDropdown = () => {
    if (!wrap || typeof wrap.getBoundingClientRect !== 'function') return;
    const vw = window.innerWidth || 1024;
    const r = wrap.getBoundingClientRect();
    const maxW = Math.max(180, vw - 16);
    results.style.maxWidth = `${maxW}px`;
    const over = r.left + Math.min(maxW, Math.max(230, r.width)) - (vw - 8);
    results.style.left = over > 0 ? `${Math.max(8 - r.left, -over)}px` : '0px';
  };
  const selectItem = (item) => { if (!item) return; onSelect(item.dataset.id); close(); setExpanded(false); input.blur(); };

  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    if (clearBtn) clearBtn.hidden = !(input.value.length > 0 || toolbar?.classList.contains('search-expanded'));
    if (!q) { close(); return; }
    const st = getState();
    const persons = st.persons || [];
    const personMap = Object.fromEntries(persons.map((p) => [p.id, p]));
    const parentOf = Object.fromEntries((st.relationships || []).map((r) => [r.child_id, r.parent_id]));
    const matches = persons.filter((p) => [p.name_en, p.name_hi, p.spouse_en, p.spouse_hi].some((v) => (v || '').toLowerCase().includes(q))).slice(0, 8);
    results.textContent = '';
    activeIdx = -1;
    if (!matches.length) results.appendChild(makeEl('div', 'search-empty', 'No matches'));
    for (const p of matches) {
      const item = makeEl('div', 'search-item');
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', 'false');
      item.dataset.id = p.id;
      item.appendChild(makeEl('span', 'search-name', p.name_en || '(unnamed)'));
      if (p.name_hi) item.appendChild(makeEl('span', 'hi', p.name_hi));
      const hint = buildSearchHint(p, personMap, parentOf);
      if (hint) item.appendChild(makeEl('span', 'search-hint', hint));
      results.appendChild(item);
    }
    results.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    clampDropdown();
  });

  clearBtn?.addEventListener('click', (e) => {
    e.stopPropagation(); input.value = ''; close();
    if (toolbar?.classList.contains('search-expanded')) setExpanded(false);
    else { clearBtn.hidden = true; input.focus(); }
  });
  toggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation(); const opening = !toolbar?.classList.contains('search-expanded');
    setExpanded(opening); if (opening) input.focus(); else close();
  });
  results.addEventListener('click', (e) => selectItem(e.target.closest('.search-item')));
  input.addEventListener('keydown', (e) => {
    const items = results.querySelectorAll('.search-item');
    if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); activeIdx = (activeIdx + 1) % items.length; syncActive(); }
    else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); activeIdx = activeIdx <= 0 ? items.length - 1 : activeIdx - 1; syncActive(); }
    else if (e.key === 'Enter' && items.length && !results.hidden) { e.preventDefault(); selectItem(items[activeIdx >= 0 ? activeIdx : 0]); }
    else if (e.key === 'Escape') { close(); setExpanded(false); input.blur(); }
  });
  document.addEventListener('click', (e) => {
    if (!results.hidden && !e.target.closest('#search-wrap')) close();
    if (toolbar?.classList.contains('search-expanded') && !input.value && !e.target.closest('#search-wrap') && !e.target.closest('#btn-search-toggle')) setExpanded(false);
  });
}

export function wireHelp() {
  const btn = document.getElementById('btn-help');
  const pop = document.getElementById('help-popover');
  if (!btn || !pop) return;
  const openHelp = (anchor) => {
    if (!pop.hidden) { pop.hidden = true; return; }
    pop.hidden = false;
    clampPopover(pop, anchor?.offsetWidth ? anchor.getBoundingClientRect() : null, false);
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); openHelp(btn); });
  pop.__openFromAnchor = openHelp;
  document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target) && !btn.contains(e.target) && !e.target.closest('#more-help')) pop.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') pop.hidden = true; });
}

function wireExportDialog() {
  const exportBtn = document.getElementById('btn-export');
  const dialog = document.getElementById('export-dialog');
  if (!exportBtn || !dialog) return;
  const sync = () => {
    const fmt = document.querySelector('#export-form [name="format"]:checked')?.value || 'png';
    const setDis = (id, v) => { const el = document.getElementById(id); if (el) el.disabled = v; };
    setDis('fs-paper', fmt !== 'pdf'); setDis('fs-orient', fmt !== 'pdf'); setDis('fs-lang', fmt === 'review');
  };
  document.querySelectorAll('#export-form [name="format"]').forEach((el) => el.addEventListener('change', sync));
  const openExport = (anchor) => {
    if (dialog.open) { dialog.close(); return; }
    sync();
    dialog.style.visibility = 'hidden';
    dialog.show();
    clampPopover(dialog, anchor?.offsetWidth ? anchor.getBoundingClientRect() : null, true);
    dialog.style.visibility = '';
  };
  dialog.__openFromAnchor = openExport;
  exportBtn.addEventListener('click', (e) => { e.stopPropagation(); openExport(exportBtn); });
  document.addEventListener('click', (e) => { if (dialog.open && !dialog.contains(e.target) && !exportBtn.contains(e.target) && !e.target.closest('#more-export')) dialog.close(); });
  document.getElementById('btn-export-cancel')?.addEventListener('click', () => dialog.close());
  document.getElementById('btn-export-confirm')?.addEventListener('click', () => {
    const form = document.getElementById('export-form');
    const pick = (n, d) => form.querySelector(`[name="${n}"]:checked`)?.value || d;
    dialog.close();
    window.doExport?.({ format: pick('format', 'png'), lang: pick('lang', 'en'), paper: pick('paper', 'a2'), orient: pick('orient', 'landscape') });
  });
}

export function wireMoreMenu() {
  const btn = document.getElementById('btn-more');
  const menu = document.getElementById('more-menu');
  if (!btn || !menu) return;
  const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = menu.hidden;
    menu.hidden = !opening;
    btn.setAttribute('aria-expanded', String(opening));
    if (opening) clampPopover(menu, btn.getBoundingClientRect(), true);
  });
  const bind = (id, fn) => document.getElementById(id)?.addEventListener('click', (e) => { e.stopPropagation(); close(); fn(); });
  bind('more-add', () => window.openNew?.(null));
  bind('more-history', () => document.getElementById('btn-history')?.click());
  bind('more-minimap', () => document.getElementById('btn-minimap')?.click());
  bind('more-help', () => document.getElementById('help-popover')?.__openFromAnchor?.(btn));
  bind('more-export', () => document.getElementById('export-dialog')?.__openFromAnchor?.(btn));
  document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
}

async function init() {
  const slug = detectVillageSlug();
  activeClient = createVillageClient({ slug, mode: 'tree' });
  activeOverlay = createOverlay({ slug, client: activeClient });
  Object.assign(window, { api: activeClient, overlay: activeOverlay, setState, refreshWithOverlay, editTitle, focusOnPerson });
  subscribe(handleStateRender);
  setState({ slug, isMock: activeClient.isMock, client: activeClient });
  renderDemoBanner(activeClient);
  initSidebar({ client: activeClient });
  initBottomSheet();
  document.getElementById('btn-lang')?.addEventListener('click', () => {
    const newLang = getState().lang === 'en' ? 'hi' : 'en';
    setState({ lang: newLang });
    const lbl = document.getElementById('lang-label');
    if (lbl) lbl.textContent = newLang.toUpperCase();
  });
  document.getElementById('tree-viewport')?.addEventListener('click', () => { closeSidebar(); closeBottomSheet(); });
  wireExportDialog(); wireHelp(); wireMoreMenu(); wireLock(activeClient); wireSearch();
  try {
    const gate = await activeClient.getGate();
    setState({ gate: Object.freeze(gate) });
    if (gate.locked === 'view') {
      showViewGate({
        label: gate.label || 'Protected Vanshavali',
        onUnlock: async (passcode) => {
          await activeClient.unlock(passcode);
          setState({ gate: Object.freeze(await activeClient.getGate()) });
          hideViewGate();
          await loadTreeData(activeClient);
        },
      });
      return;
    }
  } catch (err) { console.error('Gate check failed:', err.message); }
  await loadTreeData(activeClient);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
