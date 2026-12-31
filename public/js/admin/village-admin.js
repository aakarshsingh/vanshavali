// ES-module Village-Admin console for /:slug/admin and /mock/admin.
// Works online via HttpVillageClient and offline via LocalMockClient using strict DOM builders.

import { createVillageClient, detectVillageSlug } from '../clients/index.js';
import { attachTransliterate } from '../transliterate.js';
import { createCurationController } from './village-admin-curation.js';

const DEFAULT_PASSCODE = { has_passcode: false, require_for_view: false, require_for_edit: false, passcode_version: 1 };
const personLabel = (p) => (p ? (p.name_en || p.name_hi || '(unnamed)') : '(unnamed)');
const toLineageRow = (p) => ({
  id: p.id || null, name_en: p.name_en || '', name_hi: p.name_hi || '',
  birth_year: p.birth_year != null ? String(p.birth_year) : '',
  death_year: p.death_year != null ? String(p.death_year) : '', deceased: p.deceased !== false,
});

function makeEl(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') node.textContent = String(v);
    else if (k === 'class') node.setAttribute('class', v);
    else if (k === 'checked') { node.checked = true; node.defaultChecked = true; }
    else if (k === 'hidden') node.hidden = true;
    else if (k === 'disabled') node.disabled = true;
    else node.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== undefined && c !== null && c !== false) node.append(c);
  return node;
}

function setMsg(el, text, cls) {
  if (!el) return;
  if (cls) el.setAttribute('class', cls);
  el.textContent = text || '';
  el.hidden = !text;
}

async function withBusy(btn, busyText, fn) {
  const idle = btn.textContent;
  btn.disabled = true;
  btn.textContent = busyText;
  try { return await fn(); }
  finally { btn.disabled = false; btn.textContent = idle; }
}

export function passcodeStatusText(pc) {
  if (!pc || !pc.has_passcode) return 'Passcode: Off';
  if (pc.require_for_view && pc.require_for_edit) return 'Passcode: View & Edit';
  if (pc.require_for_view) return 'Passcode: View';
  if (pc.require_for_edit) return 'Passcode: Edit';
  return 'Passcode: Set (gates off)';
}

export function createVillageAdminApp({ root, doc, win, client, slug, demoBanner, genericTitle = doc.title }) {
  const treeHref = `/${encodeURIComponent(slug)}`;
  const state = { username: null, settings: null, passcode: { ...DEFAULT_PASSCODE }, people: [], lineage: [], lineageFocal: null };
  let refs = null;
  let curation = null;

  const h = (tag, attrs, children) => makeEl(doc, tag, attrs, children);
  const field = (labelText, attrs, val = '', extra = []) => {
    const input = h('input', attrs);
    if (val !== undefined && val !== null) input.value = String(val);
    return { label: h('label', {}, [labelText, input, ...extra]), input };
  };
  const canTranslit = () => typeof document !== 'undefined' && doc === document;
  const setAuthLayout = (on) => { if (doc.body && doc.body.classList) doc.body.classList.toggle('super-auth-mode', on); };
  const showTitle = () => (doc.title = `${state.settings.title_en || slug} · Admin`);

  function mountDemoBanner() {
    const banner = demoBanner || (doc.getElementById ? doc.getElementById('demo-banner') : null);
    if (!banner) return;
    if (!client.isMock) { banner.hidden = true; return; }
    banner.textContent = '';
    const resetBtn = h('button', { type: 'button', id: 'btn-reset-demo', class: 'demo-banner-btn', text: 'Reset Demo' });
    resetBtn.addEventListener('click', async () => {
      resetBtn.disabled = true;
      try { await client.resetDemo(); if (win?.location?.reload) win.location.reload(); else await boot(); }
      finally { resetBtn.disabled = false; }
    });
    banner.append(
      h('span', { class: 'demo-banner-text', text: 'Demo mode · changes stay in your browser' }),
      h('div', { class: 'demo-banner-actions' }, [h('a', { href: '/mock', class: 'demo-banner-link', text: '← Back to Demo Tree' }), resetBtn]),
    );
    banner.hidden = false;
  }

  function handleUnauthorized(err) {
    if (!err || err.status !== 401) return false;
    state.username = null;
    renderLogin('Session expired. Please sign in again.');
    return true;
  }

  function renderLogin(notice = '') {
    setAuthLayout(true);
    doc.title = genericTitle;
    root.textContent = '';
    const u = field('Username', { type: 'text', id: 'va-user', autocomplete: 'username', required: 'true' });
    const p = field('Password', { type: 'password', id: 'va-pass', autocomplete: 'current-password', required: 'true' });
    const submitBtn = h('button', { type: 'submit', class: 'btn super-auth-btn', id: 'va-submit', text: 'Sign in' });
    const errEl = h('div', { class: 'form-error', id: 'va-error', hidden: !notice, text: notice });
    const form = h('form', { id: 'village-login-form', novalidate: 'true' }, [u.label, p.label, submitBtn, errEl]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); setMsg(errEl, '');
      const username = u.input.value.trim(); const password = p.input.value;
      if (!client.isMock && (!username || !password)) { setMsg(errEl, 'Username and password are required.'); return; }
      try { await withBusy(submitBtn, 'Signing in…', async () => { const res = await client.login(username, password); state.username = (res && res.username) || username || 'admin'; await renderDashboard(); }); }
      catch (err) { setMsg(errEl, err.message); }
    });
    root.append(h('div', { class: 'super-auth-wrap' }, [h('section', { class: 'admin-card super-auth-card' }, [
      h('h1', { text: 'Village Admin Sign In' }),
      h('p', { class: 'muted super-auth-sub', text: `Village: /${slug}` }),
      form,
      h('div', { class: 'super-auth-foot' }, [h('a', { class: 'admin-back-link', href: treeHref, text: '← Back to Tree' })]),
    ])]));
  }

  function populateFocalDropdown() {
    if (!refs || !refs.focalSelect) return;
    const sel = refs.focalSelect;
    const current = (state.settings && state.settings.focal_person_id) || '';
    sel.textContent = '';
    const noneOpt = h('option', { value: '', text: '(None — auto)' });
    if (!current) noneOpt.selected = true;
    sel.append(noneOpt);
    for (const p of state.people.slice().sort((a, b) => personLabel(a).localeCompare(personLabel(b)))) {
      const opt = h('option', { value: p.id, text: p.name_hi ? `${personLabel(p)} (${p.name_hi})` : personLabel(p) });
      if (p.id === current) opt.selected = true;
      sel.append(opt);
    }
    sel.value = current;
  }

  function syncLineageVisibility() {
    if (!refs || !refs.lineageCard) return false;
    const on = Boolean(state.settings && state.settings.ancestor_strip_enabled);
    refs.lineageCard.hidden = !on;
    return on;
  }

  function buildTreeProfileCard() {
    const s = state.settings || {};
    const titleChips = h('div', { class: 'chip-row' });
    const titleEn = field('Title (English)', { type: 'text', id: 'tp-title-en', maxLength: '120', autocomplete: 'off' }, s.title_en || '', [titleChips]);
    const titleHi = field('Title (Hindi)', { type: 'text', id: 'tp-title-hi', class: 'devanagari-text', maxLength: '120', autocomplete: 'off' }, s.title_hi || '');
    const focalSelect = h('select', { id: 'tp-focal' });
    const stripCb = h('input', { type: 'checkbox', id: 'tp-strip-enabled' });
    stripCb.checked = s.ancestor_strip_enabled === true;
    const era = field('Ancestor era caption (optional)', { type: 'text', id: 'tp-era-caption', maxLength: '80', placeholder: 'e.g. 1850 – 1950', autocomplete: 'off' }, s.ancestor_era_caption || '');
    const eraWrap = h('div', { id: 'tp-era-wrap', class: 'va-collapsible', hidden: !stripCb.checked }, [era.label]);
    const saveBtn = h('button', { type: 'submit', class: 'btn', id: 'tp-save', text: 'Save profile' });
    const errEl = h('div', { class: 'form-error', id: 'tp-error', hidden: true });
    const okEl = h('div', { class: 'form-ok', id: 'tp-ok', hidden: true });
    stripCb.addEventListener('change', () => { eraWrap.hidden = !stripCb.checked; });

    const form = h('form', { id: 'tree-profile-form', novalidate: 'true' }, [
      titleEn.label, titleHi.label, h('label', {}, ['Focal person', focalSelect]),
      h('label', { class: 'switch' }, [stripCb, 'Enable ancestor strip above focal couple']), eraWrap, saveBtn, errEl, okEl,
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setMsg(errEl, ''); setMsg(okEl, '');
      const title_en = titleEn.input.value.trim();
      if (!title_en) { setMsg(errEl, 'English title is required.'); return; }
      const stripOn = Boolean(stripCb.checked);
      const payload = {
        title_en, title_hi: titleHi.input.value.trim() || null, focal_person_id: focalSelect.value || null,
        ancestor_strip_enabled: stripOn, ancestor_era_caption: stripOn ? (era.input.value.trim() || null) : (state.settings.ancestor_era_caption || null),
      };
      try {
        await withBusy(saveBtn, 'Saving…', async () => {
          state.settings = { ...state.settings, ...(await client.updateSettings(payload)) };
          if (refs.headerTitle) refs.headerTitle.textContent = showTitle();
          if (syncLineageVisibility()) await reloadLineage();
          if (curation) await curation.reloadHistory();
          setMsg(okEl, 'Tree profile saved.');
        });
      } catch (err) { if (!handleUnauthorized(err)) setMsg(errEl, err.message); }
    });
    if (canTranslit()) attachTransliterate(titleEn.input, titleHi.input, { isMock: client.isMock, client, container: titleChips });
    return { card: h('section', { class: 'admin-card', id: 'tree-profile-card' }, [h('h2', { text: 'Tree Profile & Ancestor Strip' }), form]), focalSelect };
  }

  function buildPasscodeCard() {
    const statusBadge = h('span', { class: 'badge', id: 'pc-badge' });
    const pc = field('Village passcode', { type: 'password', id: 'pc-input', autocomplete: 'new-password', placeholder: 'Enter new passcode (min 4 characters)' });
    const viewCb = h('input', { type: 'checkbox', id: 'pc-req-view' });
    const editCb = h('input', { type: 'checkbox', id: 'pc-req-edit' });
    const viewLabel = h('label', { class: 'switch' }, [viewCb, 'Require passcode to View']);
    const editLabel = h('label', { class: 'switch' }, [editCb, 'Require passcode to Edit']);
    const saveBtn = h('button', { type: 'submit', class: 'btn', id: 'pc-save', text: 'Save passcode' });
    const clearBtn = h('button', { type: 'button', class: 'btn btn-danger', id: 'pc-clear', text: 'Clear passcode' });
    const errEl = h('div', { class: 'form-error', id: 'pc-error', hidden: true });
    const okEl = h('div', { class: 'form-ok', id: 'pc-ok', hidden: true });

    const syncControls = (syncChecks = false) => {
      const cur = state.passcode;
      const has = Boolean(cur.has_passcode);
      const canTick = has || pc.input.value.length >= 4;
      if (syncChecks) { viewCb.checked = Boolean(cur.require_for_view); editCb.checked = Boolean(cur.require_for_edit); }
      viewCb.disabled = !canTick; editCb.disabled = !canTick;
      viewLabel.classList.toggle('switch--disabled', !canTick);
      editLabel.classList.toggle('switch--disabled', !canTick);
      clearBtn.hidden = !has;
      pc.input.setAttribute('placeholder', has ? 'Enter new passcode to change (min 4 chars)' : 'Enter new passcode (min 4 characters)');
      statusBadge.textContent = passcodeStatusText(cur);
      statusBadge.setAttribute('class', has && (cur.require_for_view || cur.require_for_edit) ? 'badge badge-on' : 'badge');
    };
    pc.input.addEventListener('input', () => syncControls(false));

    const onGateToggle = async (cb) => {
      if (!state.passcode.has_passcode || pc.input.value.length > 0) return;
      setMsg(errEl, ''); setMsg(okEl, '');
      viewCb.disabled = true; editCb.disabled = true;
      try {
        const res = await client.updatePasscode({ require_for_view: viewCb.checked, require_for_edit: editCb.checked });
        state.passcode = res.passcode || state.passcode;
        setMsg(okEl, 'Protection gates updated.');
      } catch (err) { cb.checked = !cb.checked; if (!handleUnauthorized(err)) setMsg(errEl, err.message); }
      finally { syncControls(true); }
    };
    viewCb.addEventListener('change', () => onGateToggle(viewCb));
    editCb.addEventListener('change', () => onGateToggle(editCb));

    const form = h('form', { id: 'passcode-form', novalidate: 'true' }, [
      h('div', { class: 'passcode-status-row' }, [h('span', { class: 'muted', text: 'Current status' }), statusBadge]),
      pc.label, viewLabel, editLabel, h('div', { class: 'passcode-actions' }, [saveBtn, clearBtn]), errEl, okEl,
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); setMsg(errEl, ''); setMsg(okEl, '');
      const raw = pc.input.value;
      if ((!state.passcode.has_passcode && raw.length < 4) || (raw.length > 0 && raw.length < 4)) { setMsg(errEl, 'Passcode must be at least 4 characters.'); return; }
      const prevVer = state.passcode.passcode_version;
      const payload = { require_for_view: Boolean(viewCb.checked), require_for_edit: Boolean(editCb.checked), ...(raw ? { passcode: raw } : {}) };
      try {
        await withBusy(saveBtn, 'Saving…', async () => {
          state.passcode = (await client.updatePasscode(payload)).passcode || state.passcode; pc.input.value = '';
          const reset = Boolean(state.passcode.revoked_sessions) || state.passcode.passcode_version !== prevVer;
          setMsg(okEl, reset ? 'Passcode saved. Existing visitor sessions for this village were reset.' : 'Passcode settings saved.');
        });
      } catch (err) { if (!handleUnauthorized(err)) setMsg(errEl, err.message); }
      finally { syncControls(true); }
    });
    clearBtn.addEventListener('click', async () => {
      if (win?.confirm && !win.confirm('Clear village passcode? View and Edit protection will turn off and existing visitor sessions will be reset.')) return;
      setMsg(errEl, ''); setMsg(okEl, '');
      try {
        await withBusy(clearBtn, 'Clearing…', async () => {
          const res = await client.updatePasscode({ clear_passcode: true });
          state.passcode = res.passcode || { ...DEFAULT_PASSCODE, passcode_version: state.passcode.passcode_version + 1 };
          pc.input.value = ''; setMsg(okEl, 'Passcode cleared. Existing visitor sessions for this village were reset.');
        });
      } catch (err) { if (!handleUnauthorized(err)) setMsg(errEl, err.message); }
      finally { syncControls(true); }
    });
    syncControls(true);
    return h('section', { class: 'admin-card', id: 'passcode-card' }, [h('h2', { text: 'Passcode Protection' }), form]);
  }

  function buildModerationCard() {
    const s = state.settings || {};
    const errEl = h('div', { class: 'form-error', id: 'mod-error', hidden: true });
    const stack = h('div', { class: 'settings-stack' });
    const toggles = [
      ['mod-toggle', 'Require approval for public edits', 'moderation_enabled', (v) => client.setModeration(v), 'ON — public edits wait in the queue.', 'OFF — public edits apply immediately.'],
      ['dec-toggle', 'Show years for deceased people (birth + death)', 'show_years_deceased', (v) => client.setShowYearsDeceased(v), 'ON — deceased people show birth and death years.', 'OFF — deceased people show no years publicly.'],
      ['liv-toggle', 'Show birth year for living people', 'show_birth_year_living', (v) => client.setShowBirthYearLiving(v), 'ON — living people show their birth year.', 'OFF — living people show no years publicly.'],
    ];
    for (const [id, label, key, call, onText, offText] of toggles) {
      const cb = h('input', { type: 'checkbox', id });
      cb.checked = s[key] === true;
      const hint = h('p', { class: 'muted', text: cb.checked ? onText : offText });
      cb.addEventListener('change', async () => {
        setMsg(errEl, ''); cb.disabled = true; hint.textContent = 'Saving…';
        try { const r = await call(cb.checked); cb.checked = r[key] === true; state.settings[key] = cb.checked; }
        catch (err) { cb.checked = !cb.checked; if (!handleUnauthorized(err)) setMsg(errEl, err.message); }
        finally { hint.textContent = cb.checked ? onText : offText; cb.disabled = false; }
      });
      stack.append(h('div', { class: 'settings-group' }, [h('label', { class: 'switch' }, [cb, label]), hint]));
    }
    stack.append(errEl);
    return h('section', { class: 'admin-card admin-wide', id: 'moderation-card' }, [h('h2', { text: 'Moderation & Year Visibility' }), stack]);
  }

  function renderLineageEditor() {
    if (!refs || !refs.lineageBox) return;
    const box = refs.lineageBox;
    box.textContent = '';
    const listEl = h('div', { class: 'lin-list' });
    if (!state.lineage.length) listEl.append(h('p', { class: 'muted', text: 'No ancestors in the chain yet.' }));
    state.lineage.forEach((a, i) => {
      const bind = (attrs, key) => { const el = h('input', attrs); el.value = a[key]; el.addEventListener('input', () => { a[key] = el.value; }); return el; };
      const enIn = bind({ type: 'text', placeholder: 'Name (English)' }, 'name_en');
      const hiIn = bind({ type: 'text', class: 'devanagari-text', placeholder: 'नाम' }, 'name_hi');
      const swap = (j) => () => { [state.lineage[j], state.lineage[i]] = [state.lineage[i], state.lineage[j]]; renderLineageEditor(); };
      const upBtn = h('button', { type: 'button', class: 'btn btn-ghost lin-mini', disabled: i === 0, text: '↑' });
      const dnBtn = h('button', { type: 'button', class: 'btn btn-ghost lin-mini', disabled: i === state.lineage.length - 1, text: '↓' });
      const rmBtn = h('button', { type: 'button', class: 'btn btn-danger lin-mini', text: '✕' });
      upBtn.addEventListener('click', swap(i - 1)); dnBtn.addEventListener('click', swap(i + 1));
      rmBtn.addEventListener('click', () => { state.lineage.splice(i, 1); renderLineageEditor(); });
      const chips = h('div', { class: 'lin-chips chip-row' });
      listEl.append(h('div', { class: 'lin-row' }, [
        h('span', { class: 'lin-gen', text: String(i + 1) }), enIn, hiIn,
        bind({ type: 'number', class: 'lin-year', placeholder: 'Birth' }, 'birth_year'),
        bind({ type: 'number', class: 'lin-year', placeholder: 'Death' }, 'death_year'),
        h('span', { class: 'lin-ops' }, [upBtn, dnBtn, rmBtn]), chips,
      ]));
      if (canTranslit()) attachTransliterate(enIn, hiIn, { isMock: client.isMock, client, container: chips });
    });

    const addBtn = h('button', { type: 'button', class: 'btn btn-ghost', id: 'lin-add', text: '+ Add generation' });
    const saveBtn = h('button', { type: 'button', class: 'btn', id: 'lin-save', disabled: !state.lineageFocal, text: 'Save lineage' });
    const errEl = h('div', { class: 'form-error', id: 'lin-error', hidden: true });
    const okEl = h('div', { class: 'form-ok', id: 'lin-ok', hidden: true });
    addBtn.addEventListener('click', () => { state.lineage.push(toLineageRow({})); renderLineageEditor(); });
    saveBtn.addEventListener('click', async () => {
      setMsg(errEl, ''); setMsg(okEl, '');
      const payload = state.lineage.map((a) => ({
        ...(a.id ? { id: a.id } : {}), name_en: a.name_en.trim(), name_hi: a.name_hi.trim() || null,
        birth_year: a.birth_year === '' ? null : parseInt(a.birth_year, 10),
        death_year: a.death_year === '' ? null : parseInt(a.death_year, 10), deceased: a.deceased !== false,
      }));
      if (payload.some((a) => !a.name_en)) { setMsg(errEl, 'Every generation needs an English name.'); return; }
      try {
        await withBusy(saveBtn, 'Saving…', async () => {
          const data = await client.setLineage(payload);
          state.lineage = (data.ancestors || []).map(toLineageRow);
          state.lineageFocal = data.focal || state.lineageFocal;
          renderLineageEditor();
          setMsg(doc.getElementById('lin-ok'), 'Lineage saved.');
          if (curation) { await curation.reloadPeople(); await curation.reloadHistory(); }
        });
      } catch (err) { if (!handleUnauthorized(err)) setMsg(errEl, err.message); }
    });
    const focalNode = state.lineageFocal
      ? h('div', { class: 'lin-focal' }, ['↓ ', h('strong', { text: personLabel(state.lineageFocal) }), ' ', h('span', { class: 'muted', text: '(focal — descendants below)' })])
      : h('p', { class: 'muted', text: 'Select a focal person in Tree Profile above to link an ancestor chain.' });
    box.append(h('p', { class: 'muted', text: 'Oldest first. The chain links top→down into the focal person.' }), listEl, focalNode, h('div', { class: 'lin-actions' }, [addBtn, saveBtn]), errEl, okEl);
  }

  async function reloadLineage() {
    if (!refs || !refs.lineageBox || !syncLineageVisibility()) return;
    try { const data = await client.getLineage(); state.lineage = (data.ancestors || []).map(toLineageRow); state.lineageFocal = data.focal || null; renderLineageEditor(); }
    catch (err) { if (!handleUnauthorized(err)) { refs.lineageBox.textContent = ''; refs.lineageBox.append(h('div', { class: 'form-error', text: err.message })); } }
  }

  async function renderDashboard() {
    setAuthLayout(false);
    root.textContent = '';
    try { state.settings = await client.getSettings(); state.passcode = state.settings.passcode || { ...DEFAULT_PASSCODE }; }
    catch (err) { if (!handleUnauthorized(err)) root.append(h('div', { class: 'admin-loading form-error', text: err.message })); return; }

    const headerTitle = h('h1', { text: showTitle() });
    const logoutBtn = h('button', { type: 'button', class: 'btn btn-ghost', id: 'btn-logout', text: 'Log out' });
    logoutBtn.addEventListener('click', async () => { logoutBtn.disabled = true; try { await client.logout(); } catch { /* ignore */ } await boot(); });
    const { card: profileCard, focalSelect } = buildTreeProfileCard();
    const lineageBox = h('div', { id: 'lineage-box' }, [h('p', { class: 'muted', text: 'Loading…' })]);
    const lineageCard = h('section', { class: 'admin-card admin-wide', id: 'lineage-card', hidden: !state.settings.ancestor_strip_enabled }, [h('h2', { text: 'Optional Ancestor Lineage' }), lineageBox]);

    curation = createCurationController({
      doc, win, client, h, setMsg, withBusy, onUnauthorized: handleUnauthorized,
      onPeopleUpdated: (list) => { state.people = list; populateFocalDropdown(); },
      onDataMutated: async () => {
        try { state.settings = { ...state.settings, ...(await client.getSettings()) }; if (refs.headerTitle) refs.headerTitle.textContent = showTitle(); } catch { /* ignore */ }
        await reloadLineage();
      },
    });
    refs = { headerTitle, focalSelect, lineageCard, lineageBox };
    root.append(
      h('header', { class: 'admin-bar' }, [
        h('div', { class: 'admin-bar-left' }, [h('a', { class: 'admin-back-link', href: treeHref, text: '← Back to Tree' }), headerTitle]),
        h('div', { class: 'admin-bar-right' }, [h('span', { class: 'muted', id: 'va-username', text: state.username || 'admin' }), logoutBtn]),
      ]),
      h('div', { class: 'admin-grid' }, [profileCard, buildPasscodeCard(), buildModerationCard(), lineageCard, ...curation.buildCards()]),
    );
    await curation.reloadPeople();
    await Promise.all([reloadLineage(), curation.reloadQueue(), curation.reloadHistory()]);
  }

  async function boot() {
    mountDemoBanner();
    try {
      const status = await client.authStatus();
      if (status && status.authed) { state.username = status.username || 'admin'; await renderDashboard(); } else renderLogin();
    } catch (err) { renderLogin(err.message || 'Unable to check authentication status.'); }
  }
  return { boot, state };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const start = () => {
    const root = document.getElementById('admin-root');
    if (!root) return;
    const slug = detectVillageSlug();
    createVillageAdminApp({ root, doc: document, win: window, client: createVillageClient({ slug, mode: 'admin' }), slug, demoBanner: document.getElementById('demo-banner') }).boot();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
}
