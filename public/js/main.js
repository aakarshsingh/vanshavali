// Native ES-module entry point for the family tree view (`/:slug` and `/mock`).

import { getState, setState, subscribe } from './store.js';
import { createVillageClient, detectVillageSlug } from './clients/index.js';
import { createOverlay } from './overlay.js';
import { showViewGate, hideViewGate, promptEditUnlock } from './passcode-gate.js';
import { initSidebar, closeSidebar, applyAdminTier } from './sidebar.js';

const DEFAULT_ZOOM = 1.4;
let serverBase = { tree: null, persons: [], relationships: [] };
let activeClient = null;
let activeOverlay = null;

function handleStateRender(next, prev) {
  if (next.tree === prev.tree && next.persons === prev.persons
      && next.relationships === prev.relationships && next.lang === prev.lang) return;
  if (typeof window.renderTree === 'function') window.renderTree(next);
  if (typeof window.__reapplyScale === 'function') window.__reapplyScale();
  if (typeof window.updateMinimap === 'function') window.updateMinimap();
}

export function refreshWithOverlay() {
  const merged = activeOverlay ? activeOverlay.applyOverlay(serverBase) : serverBase;
  setState({ tree: merged.tree, persons: merged.persons, relationships: merged.relationships });
}

export function editTitle() {
  const st = getState();
  if (st.locked || !st.tree) return;
  const hi = st.lang === 'hi';
  const field = hi ? 'title_hi' : 'title_en';
  const v = window.prompt(`Tree title (${hi ? 'Hindi' : 'English'}):`, st.tree[field] || '');
  if (v === null) return;
  const nv = v.trim();
  if (field === 'title_en' && !nv) return;
  window.mutate.updateTitle(field, nv)
    .then((r) => { if (!r.pending) setState({ tree: r.tree }); })
    .catch((e) => console.error('Title update failed:', e.message));
}

async function loadModerationState(client) {
  const moderation = { enabled: false, admin: false, showYearsDeceased: false, showBirthYearLiving: false };
  try {
    const s = await client.getSettings();
    moderation.enabled = s.moderation_enabled === true;
    moderation.showYearsDeceased = s.show_years_deceased === true;
    moderation.showBirthYearLiving = s.show_birth_year_living === true;
  } catch (err) {
    console.warn('Settings load failed; moderation defaults OFF:', err.message);
  }
  try {
    const auth = await client.authStatus();
    moderation.admin = auth.is_village_admin === true;
  } catch {
    moderation.admin = false;
  }
  setState({ moderation: Object.freeze(moderation) });
  applyAdminTier(moderation);
  return moderation;
}

function toggleEmptyHint(visible) {
  const hint = document.getElementById('empty-hint');
  if (hint) hint.style.display = visible ? '' : 'none';
}

function scrollNodeIntoView(viewport, node, smooth) {
  const rect = node.querySelector('rect');
  if (!rect) return;
  const s = window.__canvasScale || 1;
  const left = parseFloat(rect.getAttribute('x')) * s - viewport.clientWidth / 2 + (parseFloat(rect.getAttribute('width')) * s) / 2;
  const top = parseFloat(rect.getAttribute('y')) * s - viewport.clientHeight / 2 + (parseFloat(rect.getAttribute('height')) * s) / 2;
  if (smooth && typeof viewport.scrollTo === 'function') viewport.scrollTo({ left, top, behavior: 'smooth' });
  else { viewport.scrollLeft = left; viewport.scrollTop = top; }
}

function focusPerson(nameEn) {
  setTimeout(() => {
    const viewport = document.getElementById('tree-viewport');
    if (!viewport) return;
    if (typeof window.__setScale === 'function') window.__setScale(DEFAULT_ZOOM);
    const node = nameEn
      ? document.querySelector(`.node[data-name-en="${(typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(nameEn) : nameEn}"]`)
      : document.querySelector('.node');
    if (!node) {
      viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
      viewport.scrollTop = 0;
      return;
    }
    scrollNodeIntoView(viewport, node, false);
  }, 150);
}

export function focusOnPerson(id) {
  const viewport = document.getElementById('tree-viewport');
  const escaped = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(id) : id;
  const node = document.querySelector(`.node[data-id="${escaped}"]`);
  if (!viewport || !node) return;
  scrollNodeIntoView(viewport, node, true);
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
  } catch (err) {
    console.error('Failed to load tree:', err.message);
    toggleEmptyHint(true);
  }
}

function renderDemoBanner(client) {
  const banner = document.getElementById('demo-banner');
  if (!banner) return;
  if (!client.isMock) { banner.hidden = true; return; }

  banner.textContent = '';
  const text = document.createElement('span');
  text.className = 'demo-banner-text';
  text.textContent = 'Demo mode · changes stay in your browser';

  const actions = document.createElement('div');
  actions.className = 'demo-banner-actions';

  const adminLink = document.createElement('a');
  adminLink.href = '/mock/admin';
  adminLink.className = 'demo-banner-link';
  adminLink.textContent = 'Open Demo Admin';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.id = 'btn-reset-demo';
  resetBtn.className = 'demo-banner-btn';
  resetBtn.textContent = 'Reset Demo';
  resetBtn.addEventListener('click', async () => {
    resetBtn.disabled = true;
    try {
      const fresh = await client.resetDemo();
      if (activeOverlay) activeOverlay.clear();
      serverBase = { tree: fresh.tree, persons: fresh.persons, relationships: fresh.relationships };
      await loadModerationState(client);
      refreshWithOverlay();
      focusPerson();
      if (activeOverlay) activeOverlay.toast('Demo reset to initial family');
    } catch (err) {
      console.error('Demo reset failed:', err.message);
    } finally {
      resetBtn.disabled = false;
    }
  });

  actions.append(adminLink, resetBtn);
  banner.append(text, actions);
  banner.hidden = false;
}

function applyLock(locked) {
  setState({ locked });
  document.body.classList.toggle('locked', locked);
  const btn = document.getElementById('btn-lock');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(locked));
  btn.title = locked ? 'Locked — click to enable editing' : 'Editing — click to lock';
  btn.textContent = '';
  const icon = document.createElement('i');
  icon.setAttribute('data-lucide', locked ? 'lock' : 'lock-open');
  const lbl = document.createElement('span');
  lbl.id = 'lock-label';
  lbl.textContent = locked ? 'Locked' : 'Editing';
  btn.append(icon, lbl);
  if (window.lucide && window.lucide.createIcons) window.lucide.createIcons(btn);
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
    applyLock(false);
    applyAdminTier();
  });
  applyLock(true);
}

function wireSearch() {
  const input = document.getElementById('search-input');
  const results = document.getElementById('search-results');
  if (!input || !results) return;
  const close = () => { results.hidden = true; results.textContent = ''; };

  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { close(); return; }
    const matches = (getState().persons || []).filter((p) =>
      [p.name_en, p.name_hi, p.spouse_en, p.spouse_hi].some((v) => (v || '').toLowerCase().includes(q))
    ).slice(0, 8);

    results.textContent = '';
    if (!matches.length) {
      const empty = document.createElement('div');
      empty.className = 'search-empty';
      empty.textContent = 'No matches';
      results.appendChild(empty);
    } else {
      for (const p of matches) {
        const item = document.createElement('div');
        item.className = 'search-item';
        item.dataset.id = p.id;
        const en = document.createElement('span');
        en.textContent = p.name_en || '(unnamed)';
        item.appendChild(en);
        if (p.name_hi) {
          const hi = document.createElement('span');
          hi.className = 'hi';
          hi.textContent = p.name_hi;
          item.appendChild(hi);
        }
        results.appendChild(item);
      }
    }
    results.hidden = false;
  });

  results.addEventListener('click', (e) => {
    const item = e.target.closest('.search-item');
    if (!item) return;
    focusOnPerson(item.dataset.id);
    close();
    input.blur();
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { close(); input.blur(); } });
  document.addEventListener('click', (e) => { if (!results.hidden && !e.target.closest('#search-wrap')) close(); });
}

function wireHelp() {
  const btn = document.getElementById('btn-help');
  const pop = document.getElementById('help-popover');
  if (!btn || !pop) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!pop.hidden) { pop.hidden = true; return; }
    const r = btn.getBoundingClientRect();
    pop.hidden = false;
    pop.style.left = `${Math.max(8, r.left)}px`;
    pop.style.top = `${r.bottom + 6}px`;
  });
  document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target) && !btn.contains(e.target)) pop.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') pop.hidden = true; });
}

function wireExportDialog() {
  const exportBtn = document.getElementById('btn-export');
  const dialog = document.getElementById('export-dialog');
  const cancelBtn = document.getElementById('btn-export-cancel');
  const confirmBtn = document.getElementById('btn-export-confirm');
  if (!exportBtn || !dialog) return;

  const sync = () => {
    const fmt = document.querySelector('#export-form [name="format"]:checked')?.value || 'png';
    const fsPaper = document.getElementById('fs-paper');
    const fsOrient = document.getElementById('fs-orient');
    const fsLang = document.getElementById('fs-lang');
    if (fsPaper) fsPaper.disabled = fmt !== 'pdf';
    if (fsOrient) fsOrient.disabled = fmt !== 'pdf';
    if (fsLang) fsLang.disabled = fmt === 'review';
  };
  document.querySelectorAll('#export-form [name="format"]').forEach((el) => el.addEventListener('change', sync));

  exportBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (dialog.open) { dialog.close(); return; }
    sync();
    const r = exportBtn.getBoundingClientRect();
    dialog.style.visibility = 'hidden';
    dialog.show();
    dialog.style.left = `${Math.max(8, r.right - dialog.offsetWidth)}px`;
    dialog.style.top = `${r.bottom + 6}px`;
    dialog.style.visibility = '';
  });
  document.addEventListener('click', (e) => {
    if (dialog.open && !dialog.contains(e.target) && e.target !== exportBtn && !exportBtn.contains(e.target)) dialog.close();
  });
  cancelBtn && cancelBtn.addEventListener('click', () => dialog.close());
  confirmBtn && confirmBtn.addEventListener('click', () => {
    const form = document.getElementById('export-form');
    const pick = (n, d) => form.querySelector(`[name="${n}"]:checked`)?.value || d;
    dialog.close();
    if (typeof window.doExport === 'function') {
      window.doExport({ format: pick('format', 'png'), lang: pick('lang', 'en'), paper: pick('paper', 'a2'), orient: pick('orient', 'landscape') });
    }
  });
}

async function init() {
  const slug = detectVillageSlug();
  activeClient = createVillageClient({ slug, mode: 'tree' });
  activeOverlay = createOverlay({ slug, client: activeClient });

  // Approved transitional Stage C compatibility bridge
  Object.assign(window, {
    api: activeClient, overlay: activeOverlay, setState, refreshWithOverlay, editTitle, focusOnPerson,
  });

  subscribe(handleStateRender);
  setState({ slug, isMock: activeClient.isMock, client: activeClient });

  renderDemoBanner(activeClient);
  initSidebar({ client: activeClient });
  const btnLang = document.getElementById('btn-lang');
  const langLabel = document.getElementById('lang-label');
  btnLang && btnLang.addEventListener('click', () => {
    const newLang = getState().lang === 'en' ? 'hi' : 'en';
    setState({ lang: newLang });
    if (langLabel) langLabel.textContent = newLang.toUpperCase();
  });
  document.getElementById('tree-viewport')?.addEventListener('click', () => closeSidebar());
  wireExportDialog();
  wireHelp();
  wireLock(activeClient);
  wireSearch();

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
  } catch (err) {
    console.error('Gate check failed:', err.message);
  }
  await loadTreeData(activeClient);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
