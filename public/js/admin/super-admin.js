// ES-module Super-Admin console for /admin (restricted to super_admin accounts).
// Uses strict DOM builders (createElement + textContent) without raw HTML injection.

export const RESERVED_SLUGS = new Set([
  'admin', 'mock', 'api', 'health', 'css', 'js', 'fonts',
  'vendor', 'demo', 'assets', 'static', 'login', 'logout',
]);

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const USERNAME_RE = /^[a-zA-Z0-9_.-]+$/;
const SLUG_HINT = 'Lowercase letters, numbers, and hyphens.';

export function validateSlug(raw) {
  const normalized = String(raw || '').trim().toLowerCase();
  if (!normalized) return { valid: false, normalized: '', error: 'Slug is required.' };
  if (normalized.length < 2 || normalized.length > 48) return { valid: false, normalized, error: 'Slug must be 2 to 48 characters.' };
  if (!SLUG_RE.test(normalized)) return { valid: false, normalized, error: 'Use lowercase letters, numbers, and single hyphens.' };
  if (RESERVED_SLUGS.has(normalized)) return { valid: false, normalized, error: 'This slug is reserved.' };
  return { valid: true, normalized, error: '' };
}

export function passcodeBadgeText(v) {
  if (!v || !v.has_passcode) return 'Passcode: Off';
  if (v.require_for_view && v.require_for_edit) return 'Passcode: View & Edit';
  if (v.require_for_view) return 'Passcode: View';
  if (v.require_for_edit) return 'Passcode: Edit';
  return 'Passcode: Set (off)';
}

export function createSuperApi(fetchImpl = (...args) => fetch(...args)) {
  async function req(method, path, body) {
    const opts = { method, credentials: 'same-origin', headers: {} };
    if (method !== 'GET' && method !== 'HEAD') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body === undefined ? {} : body);
    }
    const res = await fetchImpl(`/api/super${path}`, opts);
    let data = {};
    try { data = await res.json(); } catch { data = {}; }
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }
  return {
    authStatus: () => req('GET', '/auth/status'),
    bootstrap: (username, password, bootstrap_token) => req('POST', '/auth/bootstrap', { username, password, bootstrap_token }),
    login: (username, password) => req('POST', '/auth/login', { username, password }),
    logout: () => req('POST', '/auth/logout', {}),
    listVillages: async () => (await req('GET', '/villages')).villages || [],
    createVillage: async (payload) => (await req('POST', '/villages', payload)).village,
    listAdmins: async () => (await req('GET', '/admins')).admins || [],
    createAdmin: async (payload) => (await req('POST', '/admins', payload)).admin,
    updateAdmin: async (id, payload) => (await req('PATCH', `/admins/${encodeURIComponent(id)}`, payload)).admin,
    deleteAdmin: (id) => req('DELETE', `/admins/${encodeURIComponent(id)}`),
  };
}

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

function checkedValues(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]')).filter((c) => c.checked).map((c) => c.value);
}

async function withBusy(btn, busyText, fn) {
  const idleText = btn.textContent;
  btn.disabled = true;
  btn.textContent = busyText;
  try { return await fn(); }
  finally { btn.disabled = false; btn.textContent = idleText; }
}

export function createSuperAdminApp({ root, doc, win, api }) {
  const state = { username: null, villages: [], admins: [], editingAdminId: null };
  let refs = null;
  const h = (tag, attrs, children) => makeEl(doc, tag, attrs, children);
  const badge = (text, cls = 'badge') => h('span', { class: cls, text });
  const field = (labelText, attrs, extra = []) => {
    const input = h('input', attrs);
    return { label: h('label', {}, [labelText, input, ...extra]), input };
  };

  function setAuthLayout(on) {
    if (doc.body && doc.body.classList) doc.body.classList.toggle('super-auth-mode', on);
  }

  function handleUnauthorized(err) {
    if (!err || err.status !== 401) return false;
    state.username = null;
    renderAuth({ bootstrap_available: false }, 'Session expired. Please sign in again.');
    return true;
  }

  function renderAuth(status, notice = '') {
    setAuthLayout(true);
    root.textContent = '';
    const isBoot = Boolean(status && status.bootstrap_available);
    const roleNote = !isBoot && status && status.role && status.role !== 'super_admin'
      ? h('p', { class: 'form-error', text: 'Your current session is not a super-admin account. Sign in as a super-admin.' })
      : null;

    const u = field('Username', { type: 'text', id: 'sa-user', autocomplete: 'username', required: 'true' });
    const p = field('Password', { type: 'password', id: 'sa-pass', autocomplete: isBoot ? 'new-password' : 'current-password', required: 'true' });
    const t = isBoot ? field('Bootstrap token', { type: 'password', id: 'sa-token', autocomplete: 'off', required: 'true' }) : null;
    const btn = h('button', { type: 'submit', class: 'btn super-auth-btn', id: 'sa-submit', text: isBoot ? 'Create Super Admin' : 'Sign in' });
    const errEl = h('div', { class: 'form-error', id: 'sa-error', hidden: !notice, text: notice });

    const form = h('form', { id: isBoot ? 'super-bootstrap-form' : 'super-login-form', novalidate: 'true' }, [u.label, p.label, t ? t.label : null, btn, errEl]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setMsg(errEl, '');
      const username = u.input.value.trim();
      const password = p.input.value;
      const token = t ? t.input.value.trim() : '';
      if (!username || !password || (isBoot && !token)) { setMsg(errEl, 'Please fill in all required fields.'); return; }
      try {
        await withBusy(btn, isBoot ? 'Creating…' : 'Signing in…', async () => {
          const res = isBoot ? await api.bootstrap(username, password, token) : await api.login(username, password);
          state.username = res.username || username;
          await renderDashboard();
        });
      } catch (err) { setMsg(errEl, err.message); }
    });
    root.append(h('div', { class: 'super-auth-wrap' }, [h('section', { class: 'admin-card super-auth-card' }, [
      h('h1', { text: isBoot ? 'Bootstrap Super Admin' : 'Super Admin Sign In' }),
      h('p', { class: 'muted super-auth-sub', text: isBoot ? 'Create the first super-admin account using your one-time bootstrap token.' : 'Manage family villages and village-admin accounts.' }),
      roleNote, form,
      h('div', { class: 'super-auth-foot' }, [h('a', { class: 'super-demo-link', href: '/mock', text: '← Open Demo Tree (/mock)' })]),
    ])]));
  }

  function renderVillageChecklist(container, selectedIds = []) {
    container.textContent = '';
    const selected = new Set(selectedIds);
    if (!state.villages.length) { container.append(h('p', { class: 'muted', text: 'Initialize a village first to assign it.' })); return; }
    for (const v of state.villages) {
      const cb = h('input', { type: 'checkbox', value: v.id });
      cb.checked = selected.has(v.id);
      container.append(h('label', { class: 'switch super-check-item' }, [cb, h('span', { text: `${v.title_en} (/${v.slug})` })]));
    }
  }

  function renderVillageList(listEl, countEl) {
    listEl.textContent = '';
    countEl.textContent = state.villages.length ? `(${state.villages.length})` : '';
    if (!state.villages.length) { listEl.append(h('p', { class: 'muted', text: 'No villages initialized yet.' })); return; }
    for (const v of state.villages) {
      const passOn = Boolean(v.has_passcode && (v.require_for_view || v.require_for_edit));
      listEl.append(h('div', { class: 'super-row', 'data-slug': v.slug }, [
        h('div', { class: 'super-row-main' }, [
          h('div', { class: 'super-row-title' }, [h('span', { class: 'people-name', text: v.title_en }), v.title_hi ? h('span', { class: 'muted devanagari-text', text: v.title_hi }) : null]),
          h('div', { class: 'super-row-meta' }, [
            badge(`/${v.slug}`, 'super-slug'),
            badge(v.person_count === 1 ? '1 person' : `${v.person_count || 0} people`),
            badge(v.moderation_enabled ? 'Moderation: ON' : 'Moderation: OFF', v.moderation_enabled ? 'badge badge-on' : 'badge badge-warn'),
            badge(passcodeBadgeText(v), passOn ? 'badge badge-on' : 'badge'),
            v.ancestor_strip_enabled ? badge('Ancestor strip') : null,
          ]),
        ]),
        h('div', { class: 'super-row-actions' }, [h('a', { class: 'btn btn-ghost', href: `/${v.slug}`, text: 'Open Tree' }), h('a', { class: 'btn', href: `/${v.slug}/admin`, text: 'Village Admin' })]),
      ]));
    }
  }

  function buildAssignBox(admin, statusEl) {
    const checks = h('div', { class: 'super-checklist' });
    renderVillageChecklist(checks, (admin.villages || []).map((v) => v.tree_id));
    const saveBtn = h('button', { type: 'button', class: 'btn', 'data-save-assign': admin.id, text: 'Save assignments' });
    saveBtn.addEventListener('click', async () => {
      try {
        await withBusy(saveBtn, 'Saving…', async () => {
          await api.updateAdmin(admin.id, { tree_ids: checkedValues(checks) });
          state.editingAdminId = null;
          await reloadData();
          setMsg(statusEl, `Updated village assignments for "${admin.username}".`, 'form-ok');
        });
      } catch (err) { if (!handleUnauthorized(err)) setMsg(statusEl, err.message, 'form-error'); }
    });
    return h('div', { class: 'super-assign-box' }, [checks, saveBtn]);
  }

  function buildAdminRow(a, listEl, countEl, statusEl) {
    const isSelf = a.username === state.username;
    const isSuper = a.role === 'super_admin';
    const scope = isSuper ? 'All villages' : ((a.villages || []).length ? a.villages.map((v) => `/${v.slug}`).join(', ') : 'No villages assigned');
    const actions = h('div', { class: 'super-row-actions' });

    if (!isSuper) {
      const assignBtn = h('button', { type: 'button', class: 'btn btn-ghost', 'data-assign': a.id, text: state.editingAdminId === a.id ? 'Close' : 'Assign Villages' });
      assignBtn.addEventListener('click', () => { state.editingAdminId = state.editingAdminId === a.id ? null : a.id; renderAdminList(listEl, countEl, statusEl); });
      actions.append(assignBtn);
    }
    if (!isSelf) {
      const toggleBtn = a.is_active
        ? h('button', { type: 'button', class: 'btn btn-danger', 'data-disable': a.id, text: 'Disable' })
        : h('button', { type: 'button', class: 'btn btn-ghost', 'data-enable': a.id, text: 'Re-enable' });
      const onClick = (btn, busyText, question, action, doneText) => btn.addEventListener('click', async () => {
        if (question && win && typeof win.confirm === 'function' && !win.confirm(question)) return;
        setMsg(statusEl, '');
        try {
          await withBusy(btn, busyText, async () => { await action(); await reloadData(); setMsg(statusEl, doneText, 'form-ok'); });
        } catch (err) { if (!handleUnauthorized(err)) setMsg(statusEl, err.message, 'form-error'); }
      });
      onClick(toggleBtn, 'Updating…', a.is_active && `Disable "${a.username}" and revoke all active sessions immediately?`,
        () => api.updateAdmin(a.id, { is_active: !a.is_active }),
        a.is_active ? `Disabled "${a.username}" and revoked active sessions immediately.` : `Re-enabled "${a.username}".`);
      actions.append(toggleBtn);
      if (!isSuper) {
        const deleteBtn = h('button', { type: 'button', class: 'btn btn-danger', 'data-delete': a.id, text: 'Delete' });
        onClick(deleteBtn, 'Deleting…', `Delete "${a.username}" permanently? This cannot be undone. Family data and history stay, but history will no longer show this admin's name.`,
          () => api.deleteAdmin(a.id), `Deleted "${a.username}".`);
        actions.append(deleteBtn);
      }
    }
    const row = h('div', { class: a.is_active ? 'super-row' : 'super-row super-row--inactive' }, [
      h('div', { class: 'super-row-main' }, [
        h('div', { class: 'super-row-title' }, [
          h('span', { class: 'people-name', text: isSelf ? `${a.username} (you)` : a.username }),
          badge(a.role, isSuper ? 'badge badge-on' : 'badge'),
          badge(a.is_active ? 'Active' : 'Disabled', a.is_active ? 'badge badge-on' : 'badge badge-off'),
        ]),
        h('div', { class: 'muted', text: `Scope: ${scope}` }),
      ]),
      actions,
    ]);
    if (!isSuper && state.editingAdminId === a.id) row.append(buildAssignBox(a, statusEl));
    return row;
  }

  function renderAdminList(listEl, countEl, statusEl) {
    listEl.textContent = '';
    countEl.textContent = state.admins.length ? `(${state.admins.length})` : '';
    if (!state.admins.length) { listEl.append(h('p', { class: 'muted', text: 'No admin accounts found.' })); return; }
    for (const a of state.admins) listEl.append(buildAdminRow(a, listEl, countEl, statusEl));
  }

  async function reloadData() {
    if (!refs) return;
    [state.villages, state.admins] = await Promise.all([api.listVillages(), api.listAdmins()]);
    renderVillageList(refs.villageList, refs.villageCount);
    renderVillageChecklist(refs.naVillages);
    renderAdminList(refs.adminList, refs.adminCount, refs.adminStatus);
  }

  function buildInitVillageCard() {
    const slugHint = h('div', { class: 'muted', id: 'nv-slug-hint', text: SLUG_HINT });
    const slug = field('Village slug', { type: 'text', id: 'nv-slug', placeholder: 'e.g. amnaur', autocomplete: 'off' }, [slugHint]);
    const titleEn = field('Title (English)', { type: 'text', id: 'nv-title-en', placeholder: 'e.g. Amnaur Vanshavali', autocomplete: 'off' });
    const titleHi = field('Title (Hindi, optional)', { type: 'text', id: 'nv-title-hi', class: 'devanagari-text', placeholder: 'e.g. अमनौर वंशावली', autocomplete: 'off' });
    const stripCb = h('input', { type: 'checkbox', id: 'nv-strip' });
    const era = field('Era caption (optional)', { type: 'text', id: 'nv-era', placeholder: 'e.g. 1850 – 1950', autocomplete: 'off' });
    const eraWrap = h('div', { id: 'nv-era-wrap', hidden: true }, [era.label]);
    const modCb = h('input', { type: 'checkbox', id: 'nv-moderation', checked: true });
    const submitBtn = h('button', { type: 'submit', class: 'btn', id: 'nv-submit', text: 'Init New Village' });
    const errEl = h('div', { class: 'form-error', id: 'nv-error', hidden: true });
    const okEl = h('div', { class: 'form-ok', id: 'nv-ok', hidden: true });

    slug.input.addEventListener('input', () => {
      if (!slug.input.value.trim()) { setMsg(slugHint, SLUG_HINT, 'muted'); return; }
      const check = validateSlug(slug.input.value);
      setMsg(slugHint, check.valid ? `URL: /${check.normalized}` : check.error, check.valid ? 'form-ok' : 'form-error');
    });
    stripCb.addEventListener('change', () => { eraWrap.hidden = !stripCb.checked; });

    const form = h('form', { id: 'init-village-form', novalidate: 'true' }, [
      slug.label, titleEn.label, titleHi.label,
      h('label', { class: 'switch' }, [stripCb, 'Enable ancestor strip above focal couple']), eraWrap,
      h('label', { class: 'switch' }, [modCb, 'Require approval for public edits (default ON)']), submitBtn, errEl, okEl,
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setMsg(errEl, ''); setMsg(okEl, '');
      const check = validateSlug(slug.input.value);
      if (!check.valid) { setMsg(errEl, check.error); return; }
      const title_en = titleEn.input.value.trim();
      if (!title_en) { setMsg(errEl, 'English title is required.'); return; }
      try {
        await withBusy(submitBtn, 'Creating…', async () => {
          const created = await api.createVillage({
            slug: check.normalized, title_en, title_hi: titleHi.input.value.trim() || null,
            ancestor_strip_enabled: Boolean(stripCb.checked),
            ancestor_era_caption: stripCb.checked ? (era.input.value.trim() || null) : null,
            moderation_enabled: Boolean(modCb.checked),
          });
          form.reset();
          eraWrap.hidden = true;
          setMsg(slugHint, SLUG_HINT, 'muted');
          await reloadData();
          okEl.textContent = '';
          okEl.append(`Initialized "${created.title_en}" (/${created.slug}). `,
            h('a', { href: `/${created.slug}`, class: 'demo-banner-link', text: 'Open Tree' }), ' · ',
            h('a', { href: `/${created.slug}/admin`, class: 'demo-banner-link', text: 'Village Admin' }));
          okEl.hidden = false;
        });
      } catch (err) { if (!handleUnauthorized(err)) setMsg(errEl, err.message); }
    });
    return h('section', { class: 'admin-card', id: 'init-village-card' }, [h('h2', { text: 'Init New Village' }), form]);
  }

  function buildCreateAdminCard() {
    const user = field('Username', { type: 'text', id: 'na-user', placeholder: 'e.g. village_admin', autocomplete: 'off' });
    const pass = field('Password (min 8 characters)', { type: 'password', id: 'na-pass', autocomplete: 'new-password' });
    const naVillages = h('div', { class: 'super-checklist', id: 'na-villages' });
    const submitBtn = h('button', { type: 'submit', class: 'btn', id: 'na-submit', text: 'Create Village Admin' });
    const errEl = h('div', { class: 'form-error', id: 'na-error', hidden: true });
    const okEl = h('div', { class: 'form-ok', id: 'na-ok', hidden: true });

    const form = h('form', { id: 'create-admin-form', novalidate: 'true' }, [
      user.label, pass.label, h('div', { class: 'super-field-label', text: 'Assign to villages' }),
      naVillages, submitBtn, errEl, okEl,
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setMsg(errEl, ''); setMsg(okEl, '');
      const username = user.input.value.trim();
      const password = pass.input.value;
      if (username.length < 3 || !USERNAME_RE.test(username)) { setMsg(errEl, 'Username must be at least 3 characters (letters, numbers, _, ., -).'); return; }
      if (password.length < 8) { setMsg(errEl, 'Password must be at least 8 characters.'); return; }
      try {
        await withBusy(submitBtn, 'Creating…', async () => {
          const created = await api.createAdmin({ username, password, role: 'village_admin', tree_ids: checkedValues(naVillages) });
          form.reset();
          await reloadData();
          setMsg(okEl, `Created village admin "${created.username}".`);
        });
      } catch (err) { if (!handleUnauthorized(err)) setMsg(errEl, err.message); }
    });
    return { card: h('section', { class: 'admin-card', id: 'create-admin-card' }, [h('h2', { text: 'Create Village Admin' }), form]), naVillages };
  }

  async function renderDashboard() {
    setAuthLayout(false);
    root.textContent = '';
    const logoutBtn = h('button', { type: 'button', class: 'btn btn-ghost', id: 'btn-super-logout', text: 'Log out' });
    logoutBtn.addEventListener('click', async () => { logoutBtn.disabled = true; try { await api.logout(); } catch { /* ignore */ } await boot(); });
    const villageCount = h('span', { class: 'count', id: 'village-count' });
    const villageList = h('div', { id: 'village-list' }, [h('p', { class: 'muted', text: 'Loading…' })]);
    const adminCount = h('span', { class: 'count', id: 'admin-count' });
    const adminStatus = h('div', { class: 'form-ok', id: 'admin-status-msg', hidden: true });
    const adminList = h('div', { id: 'admin-list' }, [h('p', { class: 'muted', text: 'Loading…' })]);
    const { card: createAdminCard, naVillages } = buildCreateAdminCard();
    refs = { villageList, villageCount, adminList, adminCount, adminStatus, naVillages };
    root.append(
      h('header', { class: 'admin-bar' }, [h('h1', { text: 'Vanshavali · Super Admin' }), h('div', { class: 'admin-bar-right' }, [h('a', { class: 'btn btn-ghost', href: '/mock', text: 'Demo Tree (/mock)' }), h('span', { class: 'muted', id: 'sa-username', text: state.username || 'super_admin' }), logoutBtn])]),
      h('div', { class: 'admin-grid' }, [
        buildInitVillageCard(), createAdminCard,
        h('section', { class: 'admin-card admin-wide', id: 'village-dir-card' }, [h('h2', {}, ['Village Directory ', villageCount]), villageList]),
        h('section', { class: 'admin-card admin-wide', id: 'admin-accounts-card' }, [h('h2', {}, ['Admin Accounts ', adminCount]), adminStatus, adminList]),
      ]),
    );
    try { await reloadData(); }
    catch (err) { if (!handleUnauthorized(err)) { villageList.textContent = ''; villageList.append(h('div', { class: 'form-error', text: err.message })); } }
  }

  async function boot() {
    try {
      const status = await api.authStatus();
      if (status && status.authed) { state.username = status.username || 'super_admin'; await renderDashboard(); }
      else renderAuth(status || {});
    } catch (err) { renderAuth({}, err.message || 'Unable to check authentication status.'); }
  }
  return { boot, state };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const start = () => {
    const root = document.getElementById('super-admin-root');
    if (root) createSuperAdminApp({ root, doc: document, win: window, api: createSuperApi(window.fetch.bind(window)) }).boot();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}
