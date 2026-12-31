const fs = require('fs');
const path = require('path');
const request = require('supertest');

process.env.USE_MOCK_DB = '1';
process.env.SESSION_SECRET = 'phase-d1-test-session-secret-at-least-32-bytes-long';

const app = require('../server');

function makeClassList(el) {
  const getSet = () => new Set((el.className || '').split(/\s+/).filter(Boolean));
  const write = (set) => { el.className = Array.from(set).join(' '); };
  return {
    add(...names) { const s = getSet(); names.forEach((n) => s.add(n)); write(s); },
    remove(...names) { const s = getSet(); names.forEach((n) => s.delete(n)); write(s); },
    toggle(n, force) {
      const s = getSet();
      const on = force !== undefined ? Boolean(force) : !s.has(n);
      if (on) s.add(n); else s.delete(n);
      write(s);
      return on;
    },
    contains(n) { return getSet().has(n); },
  };
}

function matchesAtom(el, atom) {
  if (!el || !el.tagName) return false;
  const attrRe = /\[([^\]=]+)(?:="((?:\\.|[^"\\])*)")?\]/g;
  let m;
  while ((m = attrRe.exec(atom)) !== null) {
    const attrName = m[1];
    const expected = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : null;
    const actual = el.attributes[attrName];
    if (actual === undefined || actual === null) return false;
    if (expected !== null && String(actual) !== expected) return false;
  }
  const base = atom.replace(/\[[^\]]+\]/g, '');
  const tokens = base.match(/(^[a-zA-Z0-9_-]+|[#.][a-zA-Z0-9_-]+)/g) || [];
  for (const tok of tokens) {
    if (tok.startsWith('#')) {
      if (el.id !== tok.slice(1)) return false;
    } else if (tok.startsWith('.')) {
      if (!el.classList.contains(tok.slice(1))) return false;
    } else if (el.tagName.toLowerCase() !== tok.toLowerCase()) {
      return false;
    }
  }
  return true;
}

function matchesSelector(el, sel) {
  const s = sel.trim();
  if (!s) return false;
  if (s.includes(',')) return s.split(',').some((p) => matchesSelector(el, p));
  const parts = s.split(/\s+/);
  if (parts.length > 1) {
    if (!matchesAtom(el, parts[parts.length - 1])) return false;
    let cur = el.parentNode;
    let idx = parts.length - 2;
    while (cur && idx >= 0) {
      if (matchesAtom(cur, parts[idx])) idx -= 1;
      cur = cur.parentNode;
    }
    return idx < 0;
  }
  return matchesAtom(el, s);
}

function createFakeEl(tag, doc) {
  const listeners = new Map();
  let innerHtmlWrites = 0;
  let textVal = '';
  const el = {
    tagName: String(tag).toUpperCase(),
    id: '',
    className: '',
    type: '',
    value: '',
    href: '',
    name: '',
    checked: false,
    disabled: false,
    hidden: false,
    attributes: {},
    dataset: {},
    children: [],
    parentNode: null,
    ownerDocument: doc,
    get innerHtmlWrites() { return innerHtmlWrites; },
    get innerHTML() { return textVal; },
    set innerHTML(v) { innerHtmlWrites += 1; textVal = String(v); this.children = []; },
    get textContent() {
      if (this.children.length === 0) return textVal;
      return this.children.map((c) => c.textContent).join('');
    },
    set textContent(v) {
      textVal = v == null ? '' : String(v);
      this.children = [];
    },
    setAttribute(k, v) {
      const val = String(v);
      this.attributes[k] = val;
      if (k === 'id') this.id = val;
      if (k === 'class') this.className = val;
      if (k === 'type') this.type = val;
      if (k === 'href') this.href = val;
      if (k === 'name') this.name = val;
      if (k === 'value') this.value = val;
      if (k === 'hidden') this.hidden = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = val;
      }
    },
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className || null;
      if (k === 'href') return this.href || this.attributes.href || null;
      return this.attributes[k] !== undefined ? this.attributes[k] : null;
    },
    removeAttribute(k) {
      delete this.attributes[k];
      if (k === 'hidden') this.hidden = false;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n == null || n === false) continue;
        if (typeof n === 'string' || typeof n === 'number') {
          const span = createFakeEl('#text', doc);
          span.textContent = String(n);
          span.parentNode = this;
          this.children.push(span);
        } else {
          n.parentNode = this;
          this.children.push(n);
        }
      }
    },
    appendChild(n) { this.append(n); return n; },
    addEventListener(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    async dispatch(evt, extra = {}) {
      const event = {
        type: evt,
        target: this,
        currentTarget: this,
        preventDefault() { this.defaultPrevented = true; },
        ...extra,
      };
      const fns = listeners.get(evt) || [];
      for (const fn of fns) {
        await fn(event);
      }
      return event;
    },
    reset() {
      const walk = (node) => {
        if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
          if (node.type === 'checkbox') {
            node.checked = Boolean(node.defaultChecked);
          } else {
            node.value = '';
          }
        }
        node.children.forEach(walk);
      };
      walk(this);
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (matchesSelector(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
  };
  el.classList = makeClassList(el);
  return el;
}

function createFakeDom() {
  const doc = {
    body: null,
    createElement(tag) { return createFakeEl(tag, doc); },
    getElementById(id) { return doc.body.querySelector(`#${id}`); },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
  };
  doc.body = createFakeEl('body', doc);
  const root = createFakeEl('main', doc);
  root.setAttribute('id', 'super-admin-root');
  doc.body.append(root);
  return { doc, root };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Phase D1: Super-Admin Console (/admin)', () => {
  test('public/super-admin.html exists, uses ES modules with zero inline scripts or CDNs, and is served at /admin', async () => {
    const htmlPath = path.join(__dirname, '..', 'public', 'super-admin.html');
    expect(fs.existsSync(htmlPath)).toBe(true);
    const html = fs.readFileSync(htmlPath, 'utf8');
    expect(html).toContain('/css/admin.css');
    expect(html).toContain('type="module"');
    expect(html).toContain('/js/admin/super-admin.js');
    expect(html).not.toMatch(/unpkg\.com|cdn\./i);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);

    const res = await request(app).get('/admin');
    expect(res.status).toBe(200);
    expect(res.text).toContain('super-admin.js');

    const jsRes = await request(app).get('/js/admin/super-admin.js');
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers['content-type']).toMatch(/javascript/);

    const cssRes = await request(app).get('/css/admin.css');
    expect(cssRes.status).toBe(200);
    expect(cssRes.text).toContain('super-auth-wrap');
  });

  test('validateSlug enforces format, length, normalization, and reserved slugs', () => {
    const { validateSlug, RESERVED_SLUGS } = require('../public/js/admin/super-admin.js');

    expect(RESERVED_SLUGS.has('admin')).toBe(true);
    expect(RESERVED_SLUGS.has('mock')).toBe(true);
    expect(RESERVED_SLUGS.has('demo')).toBe(true);

    expect(validateSlug('  Amnaur  ')).toEqual({ valid: true, normalized: 'amnaur', error: '' });
    expect(validateSlug('north-patti-2')).toEqual({ valid: true, normalized: 'north-patti-2', error: '' });
    expect(validateSlug('')).toMatchObject({ valid: false });
    expect(validateSlug('a')).toMatchObject({ valid: false });
    expect(validateSlug('bad_slug')).toMatchObject({ valid: false });
    expect(validateSlug('bad--slug')).toMatchObject({ valid: false });
    expect(validateSlug('admin')).toMatchObject({ valid: false, normalized: 'admin' });
    expect(validateSlug('mock')).toMatchObject({ valid: false, normalized: 'mock' });
  });

  test('createSuperApi sends JSON headers with same-origin credentials and maps errors cleanly', async () => {
    const { createSuperApi } = require('../public/js/admin/super-admin.js');
    const calls = [];
    const fakeFetch = jest.fn(async (url, opts = {}) => {
      calls.push({ url, opts });
      if (url.endsWith('/auth/login')) {
        return { ok: false, status: 401, json: async () => ({ error: 'Invalid credentials' }) };
      }
      return { ok: true, status: 200, json: async () => ({ villages: [] }) };
    });

    const api = createSuperApi(fakeFetch);
    await api.listVillages();
    expect(calls[0].url).toBe('/api/super/villages');
    expect(calls[0].opts.credentials).toBe('same-origin');

    await api.logout();
    expect(calls[1].url).toBe('/api/super/auth/logout');
    expect(calls[1].opts.method).toBe('POST');
    expect(calls[1].opts.headers['Content-Type']).toBe('application/json');
    expect(calls[1].opts.body).toBe('{}');

    await expect(api.login('chief', 'wrong')).rejects.toMatchObject({
      message: 'Invalid credentials',
      status: 401,
    });
  });

  test('unauthenticated login view centers cleanly with /mock link, shows non-super notice, and logs in to dashboard', async () => {
    const { createSuperAdminApp } = require('../public/js/admin/super-admin.js');
    const { doc, root } = createFakeDom();

    const api = {
      authStatus: jest.fn(async () => ({
        authed: false,
        username: null,
        role: 'village_admin',
        bootstrap_available: false,
      })),
      login: jest.fn(async () => ({ username: 'chief_admin', role: 'super_admin' })),
      listVillages: jest.fn(async () => []),
      listAdmins: jest.fn(async () => []),
    };

    const app = createSuperAdminApp({ root, doc, win: { confirm: () => true }, api });
    await app.boot();

    expect(doc.body.classList.contains('super-auth-mode')).toBe(true);
    const mockLink = root.querySelector('a[href="/mock"]');
    expect(mockLink).not.toBeNull();
    expect(root.textContent).toMatch(/super-admin/i);

    // Submit login form
    root.querySelector('#sa-user').value = 'chief_admin';
    root.querySelector('#sa-pass').value = 'StrongPass123!';
    await root.querySelector('#super-login-form').dispatch('submit');
    await flushMicrotasks();

    expect(api.login).toHaveBeenCalledWith('chief_admin', 'StrongPass123!');
    expect(doc.body.classList.contains('super-auth-mode')).toBe(false);
    expect(root.querySelector('#sa-username').textContent).toBe('chief_admin');
    expect(root.querySelector('a[href="/mock"]')).not.toBeNull();
  });

  test('Init New Village validates slug live, defaults moderation ON, creates village, and renders directory links safely', async () => {
    const { createSuperAdminApp } = require('../public/js/admin/super-admin.js');
    const { doc, root } = createFakeDom();

    const villages = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        slug: 'suryapur',
        title_en: 'Suryapur <script>alert(1)</script>',
        title_hi: 'सूर्यपुर वंशावली',
        person_count: 18,
        moderation_enabled: true,
        ancestor_strip_enabled: true,
        has_passcode: true,
        require_for_view: false,
        require_for_edit: true,
      },
    ];
    const api = {
      authStatus: jest.fn(async () => ({ authed: true, username: 'chief', role: 'super_admin', bootstrap_available: false })),
      listVillages: jest.fn(async () => villages.slice()),
      listAdmins: jest.fn(async () => []),
      createVillage: jest.fn(async (payload) => {
        const created = {
          id: '22222222-2222-4222-8222-222222222222',
          person_count: 0,
          has_passcode: false,
          require_for_view: false,
          require_for_edit: false,
          ...payload,
        };
        villages.unshift(created);
        return created;
      }),
    };

    const app = createSuperAdminApp({ root, doc, win: { confirm: () => true }, api });
    await app.boot();

    // Directory renders existing village safely via textContent (zero innerHTML writes)
    expect(root.innerHtmlWrites).toBe(0);
    expect(root.querySelector('#village-list').textContent).toContain('Suryapur <script>alert(1)</script>');
    expect(root.querySelector('#village-list').textContent).toContain('18 people');
    expect(root.querySelector('#village-list').textContent).toContain('Passcode: Edit');
    expect(root.querySelector('a[href="/suryapur"]')).not.toBeNull();
    expect(root.querySelector('a[href="/suryapur/admin"]')).not.toBeNull();

    // Moderation defaults ON; ancestor strip defaults OFF with era caption hidden
    const modCheckbox = root.querySelector('#nv-moderation');
    const stripCheckbox = root.querySelector('#nv-strip');
    const eraWrap = root.querySelector('#nv-era-wrap');
    expect(modCheckbox.checked).toBe(true);
    expect(stripCheckbox.checked).toBe(false);
    expect(eraWrap.hidden).toBe(true);

    // Live slug validation rejects reserved slug
    const slugInput = root.querySelector('#nv-slug');
    slugInput.value = 'admin';
    await slugInput.dispatch('input');
    expect(root.querySelector('#nv-slug-hint').textContent).toMatch(/reserved/i);

    // Valid slug + optional ancestor strip toggle reveals era caption
    slugInput.value = 'Amnaur';
    await slugInput.dispatch('input');
    expect(root.querySelector('#nv-slug-hint').textContent).toContain('/amnaur');

    stripCheckbox.checked = true;
    await stripCheckbox.dispatch('change');
    expect(eraWrap.hidden).toBe(false);

    root.querySelector('#nv-title-en').value = 'Amnaur Vanshavali';
    root.querySelector('#nv-title-hi').value = 'अमनौर वंशावली';
    root.querySelector('#nv-era').value = '1850 – 1950';

    await root.querySelector('#init-village-form').dispatch('submit');
    await flushMicrotasks();

    expect(api.createVillage).toHaveBeenCalledWith({
      slug: 'amnaur',
      title_en: 'Amnaur Vanshavali',
      title_hi: 'अमनौर वंशावली',
      ancestor_strip_enabled: true,
      ancestor_era_caption: '1850 – 1950',
      moderation_enabled: true,
    });
    expect(root.querySelector('a[href="/amnaur"]')).not.toBeNull();
    expect(root.querySelector('a[href="/amnaur/admin"]')).not.toBeNull();
  });

  test('Village-Admin manager creates scoped village admin, reassigns villages, and disables account with revocation notice', async () => {
    const { createSuperAdminApp } = require('../public/js/admin/super-admin.js');
    const { doc, root } = createFakeDom();

    const villages = [
      { id: '11111111-1111-4111-8111-111111111111', slug: 'amnaur', title_en: 'Amnaur', title_hi: null, person_count: 0, moderation_enabled: true },
      { id: '22222222-2222-4222-8222-222222222222', slug: 'suryapur', title_en: 'Suryapur', title_hi: null, person_count: 18, moderation_enabled: true },
    ];
    const admins = [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', username: 'chief', role: 'super_admin', is_active: true, villages: [] },
    ];

    const api = {
      authStatus: jest.fn(async () => ({ authed: true, username: 'chief', role: 'super_admin', bootstrap_available: false })),
      listVillages: jest.fn(async () => villages.slice()),
      listAdmins: jest.fn(async () => admins.map((a) => ({ ...a, villages: a.villages.slice() }))),
      createAdmin: jest.fn(async (payload) => {
        const created = {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          username: payload.username,
          role: payload.role,
          is_active: true,
          villages: villages.filter((v) => payload.tree_ids.includes(v.id))
            .map((v) => ({ tree_id: v.id, slug: v.slug, title_en: v.title_en })),
        };
        admins.push(created);
        return created;
      }),
      updateAdmin: jest.fn(async (id, patch) => {
        const target = admins.find((a) => a.id === id);
        if (patch.is_active !== undefined) target.is_active = patch.is_active;
        if (patch.tree_ids !== undefined) {
          target.villages = villages.filter((v) => patch.tree_ids.includes(v.id))
            .map((v) => ({ tree_id: v.id, slug: v.slug, title_en: v.title_en }));
        }
        return target;
      }),
    };

    const confirmSpy = jest.fn(() => true);
    const app = createSuperAdminApp({ root, doc, win: { confirm: confirmSpy }, api });
    await app.boot();

    // Super-admin's own row should not expose a Disable button
    expect(root.querySelector('button[data-disable="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]')).toBeNull();

    // Create village admin scoped to amnaur
    root.querySelector('#na-user').value = 'amnaur_mgr';
    root.querySelector('#na-pass').value = 'VillagePass123!';
    const firstCheck = root.querySelector('#na-villages input[value="11111111-1111-4111-8111-111111111111"]');
    expect(firstCheck).not.toBeNull();
    firstCheck.checked = true;

    await root.querySelector('#create-admin-form').dispatch('submit');
    await flushMicrotasks();

    expect(api.createAdmin).toHaveBeenCalledWith({
      username: 'amnaur_mgr',
      password: 'VillagePass123!',
      role: 'village_admin',
      tree_ids: ['11111111-1111-4111-8111-111111111111'],
    });

    // Disable button appears for amnaur_mgr and revokes active sessions
    const assignBtn = root.querySelector('button[data-assign="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]');
    expect(assignBtn).not.toBeNull();
    await assignBtn.dispatch('click');
    const secondCheck = root.querySelector('.super-assign-box input[value="22222222-2222-4222-8222-222222222222"]');
    expect(secondCheck).not.toBeNull();
    secondCheck.checked = true;
    await root.querySelector('button[data-save-assign="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]').dispatch('click');
    await flushMicrotasks();
    expect(api.updateAdmin).toHaveBeenCalledWith('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', {
      tree_ids: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'],
    });

    const disableBtn = root.querySelector('button[data-disable="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]');
    expect(disableBtn).not.toBeNull();
    await disableBtn.dispatch('click');
    await flushMicrotasks();

    expect(confirmSpy).toHaveBeenCalled();
    expect(api.updateAdmin).toHaveBeenCalledWith('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', { is_active: false });
    expect(root.querySelector('#admin-status-msg').textContent).toMatch(/revoked/i);
    expect(root.querySelector('button[data-enable="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]')).not.toBeNull();
  });

  test('Delete appears only for village admins and removes the account after confirmation', async () => {
    const { createSuperAdminApp } = require('../public/js/admin/super-admin.js');
    const { doc, root } = createFakeDom();
    let admins = [
      { id: 'a1', username: 'chief', role: 'super_admin', is_active: true, villages: [] },
      { id: 'a2', username: 'deputy', role: 'super_admin', is_active: true, villages: [] },
      { id: 'a3', username: 'lost_admin', role: 'village_admin', is_active: true, villages: [] },
    ];
    const api = {
      authStatus: jest.fn(async () => ({ authed: true, username: 'chief', role: 'super_admin' })),
      listVillages: jest.fn(async () => []),
      listAdmins: jest.fn(async () => admins),
      deleteAdmin: jest.fn(async (id) => { admins = admins.filter((a) => a.id !== id); }),
    };
    const confirmSpy = jest.fn(() => false);
    await createSuperAdminApp({ root, doc, win: { confirm: confirmSpy }, api }).boot();

    expect(root.querySelectorAll('button[data-delete]').map((b) => b.dataset.delete)).toEqual(['a3']);
    await root.querySelector('button[data-delete="a3"]').dispatch('click');
    expect(confirmSpy.mock.calls[0][0]).toMatch(/lost_admin.*cannot be undone/);
    expect(api.deleteAdmin).not.toHaveBeenCalled();

    confirmSpy.mockReturnValue(true);
    await root.querySelector('button[data-delete="a3"]').dispatch('click');
    expect(api.deleteAdmin).toHaveBeenCalledWith('a3');
    expect(root.querySelector('button[data-delete="a3"]')).toBeNull();
    expect(root.querySelector('#admin-status-msg').textContent).toBe('Deleted "lost_admin".');
  });

  test('supports one-time bootstrap flow when bootstrap_available is true', async () => {
    const { createSuperAdminApp } = require('../public/js/admin/super-admin.js');
    const { doc, root } = createFakeDom();

    const api = {
      authStatus: jest.fn(async () => ({ authed: false, username: null, role: null, bootstrap_available: true })),
      bootstrap: jest.fn(async () => ({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', username: 'founder', role: 'super_admin' })),
      listVillages: jest.fn(async () => []),
      listAdmins: jest.fn(async () => []),
    };

    const app = createSuperAdminApp({ root, doc, win: { confirm: () => true }, api });
    await app.boot();

    expect(root.querySelector('#super-bootstrap-form')).not.toBeNull();
    root.querySelector('#sa-user').value = 'founder';
    root.querySelector('#sa-pass').value = 'SuperPass123!';
    root.querySelector('#sa-token').value = 'one-time-token';
    await root.querySelector('#super-bootstrap-form').dispatch('submit');
    await flushMicrotasks();

    expect(api.bootstrap).toHaveBeenCalledWith('founder', 'SuperPass123!', 'one-time-token');
    expect(root.querySelector('#sa-username').textContent).toBe('founder');
  });

  test('redirects to login cleanly on 401 session expiry during dashboard actions', async () => {
    const { createSuperAdminApp } = require('../public/js/admin/super-admin.js');
    const { doc, root } = createFakeDom();

    const api = {
      authStatus: jest.fn(async () => ({ authed: true, username: 'chief', role: 'super_admin', bootstrap_available: false })),
      listVillages: jest.fn(async () => {
        const err = new Error('Unauthorized');
        err.status = 401;
        throw err;
      }),
      listAdmins: jest.fn(async () => []),
    };

    const app = createSuperAdminApp({ root, doc, win: { confirm: () => true }, api });
    await app.boot();

    expect(doc.body.classList.contains('super-auth-mode')).toBe(true);
    expect(root.querySelector('#super-login-form')).not.toBeNull();
    expect(root.querySelector('#sa-error').textContent).toMatch(/expired/i);
  });
});
