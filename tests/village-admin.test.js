const fs = require('fs');
const path = require('path');
const request = require('supertest');

process.env.USE_MOCK_DB = '1';
process.env.SESSION_SECRET = 'phase-d2-test-session-secret-at-least-32-bytes-long';

const app = require('../server');
const { splitTree } = require('../public/js/tree-layout.js');
const { LocalMockClient } = require('../public/js/clients/local-mock-client.js');

const SEED = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'public', 'demo', 'seed.json'), 'utf8')
);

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
    selected: false,
    scrollTop: 0,
    style: {},
    attributes: {},
    dataset: {},
    children: [],
    parentNode: null,
    ownerDocument: doc,
    get innerHtmlWrites() { return innerHtmlWrites; },
    get innerHTML() { return textVal; },
    set innerHTML(v) { innerHtmlWrites += 1; textVal = String(v); this.children = []; },
    get nextElementSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 ? (this.parentNode.children[idx + 1] || null) : null;
    },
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
      let cur = this;
      while (cur) {
        const fns = cur._getListeners(evt);
        for (const fn of fns) {
          event.currentTarget = cur;
          await fn(event);
        }
        cur = extra.bubbles === false ? null : cur.parentNode;
      }
      return event;
    },
    dispatchEvent(ev) {
      return this.dispatch(ev.type || 'input', ev);
    },
    _getListeners(evt) {
      return listeners.get(evt) || [];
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
  const demoBanner = createFakeEl('div', doc);
  demoBanner.setAttribute('id', 'demo-banner');
  demoBanner.hidden = true;
  const root = createFakeEl('main', doc);
  root.setAttribute('id', 'admin-root');
  doc.body.append(demoBanner, root);
  return { doc, root, demoBanner };
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Phase D2: Village-Admin Console (/:slug/admin and /mock/admin)', () => {
  test('public/admin.html loads ES-module village-admin.js with zero inline scripts, CDNs, or legacy admin scripts', async () => {
    const htmlPath = path.join(__dirname, '..', 'public', 'admin.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    expect(html).toContain('/css/admin.css');
    expect(html).toContain('type="module"');
    expect(html).toContain('/js/admin/village-admin.js');
    expect(html).not.toContain('admin-api.js');
    expect(html).not.toContain('admin-app.js');
    expect(html).not.toMatch(/unpkg\.com|cdn\./i);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);

    expect(fs.existsSync(path.join(__dirname, '..', 'public', 'js', 'admin', 'admin-api.js'))).toBe(false);
    expect(fs.existsSync(path.join(__dirname, '..', 'public', 'js', 'admin', 'admin-app.js'))).toBe(false);

    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'admin.css'), 'utf8');
    expect(css).toContain('Noto Sans Devanagari');

    const res = await request(app).get('/mock/admin');
    expect(res.status).toBe(200);
    expect(res.text).toContain('village-admin.js');

    const jsRes = await request(app).get('/js/admin/village-admin.js');
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers['content-type']).toMatch(/javascript/);

    const curationRes = await request(app).get('/js/admin/village-admin-curation.js');
    expect(curationRes.status).toBe(200);
    expect(curationRes.headers['content-type']).toMatch(/javascript/);

    const peopleRes = await request(app).get('/js/admin/village-admin-people.js');
    expect(peopleRes.status).toBe(200);
    expect(peopleRes.headers['content-type']).toMatch(/javascript/);
  });

  test('splitTree honors ancestorStripEnabled=false and explicit focalPersonId while staying backward-compatible', () => {
    const persons = SEED.persons;
    const rels = SEED.relationships;
    const focalId = SEED.focal_person_id;
    const thirdAncestorId = '10000000-0000-4000-8000-000000000003';

    // Default (legacy call): peels 3 single-child ancestors into ancestorChain
    const legacy = splitTree(persons, rels);
    expect(legacy.ancestorChain).toHaveLength(3);
    expect(legacy.focalId).toBe(focalId);

    // Strip disabled: keeps full tree without peeling any ancestor into strip
    const stripOff = splitTree(persons, rels, {
      focalPersonId: focalId,
      ancestorStripEnabled: false,
    });
    expect(stripOff.ancestorChain).toEqual([]);
    expect(stripOff.focalId).toBe(focalId);
    expect(stripOff.descendantPersons).toHaveLength(persons.length);
    expect(stripOff.descendantRelationships).toHaveLength(rels.length);

    // Explicit focalPersonId higher in chain: trims ancestor strip to ancestors above chosen focal
    const higherFocal = splitTree(persons, rels, {
      focalPersonId: thirdAncestorId,
      ancestorStripEnabled: true,
    });
    expect(higherFocal.focalId).toBe(thirdAncestorId);
    expect(higherFocal.ancestorChain).toHaveLength(2);
    expect(higherFocal.descendantPersons.some((p) => p.id === thirdAncestorId)).toBe(true);
    expect(higherFocal.descendantPersons.some((p) => p.id === focalId)).toBe(true);
  });

  test('unauthenticated village login shows "← Back to Tree" link and logs into village dashboard cleanly', async () => {
    const { createVillageAdminApp } = require('../public/js/admin/village-admin.js');
    const { doc, root, demoBanner } = createFakeDom();

    const api = {
      isMock: false,
      slug: 'amnaur',
      authStatus: jest.fn(async () => ({ authed: false, is_village_admin: false, username: null, role: null })),
      login: jest.fn(async () => ({ username: 'amnaur_admin', role: 'village_admin' })),
      logout: jest.fn(async () => ({ ok: true })),
      getSettings: jest.fn(async () => ({
        title_en: 'Amnaur Vanshavali',
        title_hi: 'अमनौर वंशावली',
        focal_person_id: null,
        ancestor_strip_enabled: false,
        ancestor_era_caption: null,
        moderation_enabled: true,
        show_years_deceased: true,
        show_birth_year_living: false,
        passcode: { has_passcode: false, require_for_view: false, require_for_edit: false, passcode_version: 1 },
      })),
      listPersons: jest.fn(async () => []),
      getTree: jest.fn(async () => ({ tree: {}, persons: [], relationships: [] })),
      getLineage: jest.fn(async () => ({ ancestors: [], focal: null })),
      listChanges: jest.fn(async () => []),
    };

    const va = createVillageAdminApp({ root, doc, win: { confirm: () => true }, client: api, slug: 'amnaur', demoBanner });
    await va.boot();

    const backOnLogin = root.querySelector('a[href="/amnaur"]');
    expect(backOnLogin).not.toBeNull();
    expect(backOnLogin.textContent).toContain('Back to Tree');

    root.querySelector('#va-user').value = 'amnaur_admin';
    root.querySelector('#va-pass').value = 'StrongPass123!';
    await root.querySelector('#village-login-form').dispatch('submit');
    await flushMicrotasks();

    expect(api.login).toHaveBeenCalledWith('amnaur_admin', 'StrongPass123!');
    const backOnDash = root.querySelector('a[href="/amnaur"]');
    expect(backOnDash).not.toBeNull();
    expect(backOnDash.textContent).toContain('Back to Tree');
    // Ancestor strip is OFF -> lineage section must be hidden
    expect(root.querySelector('#lineage-card').hidden).toBe(true);
    expect(root.innerHtmlWrites).toBe(0);
  });

  test('browser tab names the village only while signed in, and follows title edits', async () => {
    const { createVillageAdminApp } = require('../public/js/admin/village-admin.js');
    const { doc, root, demoBanner } = createFakeDom();
    const genericTitle = 'Village Admin · Vanshavali';
    doc.title = genericTitle;
    let authed = false;
    let settings = { title_en: 'Suryapur Lineage', title_hi: null, ancestor_strip_enabled: false };
    const api = {
      isMock: false,
      authStatus: async () => ({ authed, username: 'mgr' }),
      login: async () => { authed = true; return { username: 'mgr' }; },
      logout: async () => { authed = false; },
      getSettings: async () => settings,
      updateSettings: async (patch) => { settings = { ...settings, ...patch }; return settings; },
      setModeration: async () => { throw Object.assign(new Error('Unauthorized'), { status: 401 }); },
      listPersons: async () => [],
      getTree: async () => ({ tree: {}, persons: [], relationships: [] }),
      getLineage: async () => ({ ancestors: [], focal: null }),
      listChanges: async () => [],
    };
    const signIn = async () => {
      root.querySelector('#va-user').value = 'mgr';
      root.querySelector('#va-pass').value = 'StrongPass123!';
      await root.querySelector('#village-login-form').dispatch('submit');
      await flushMicrotasks();
    };

    await createVillageAdminApp({ root, doc, win: {}, client: api, slug: 'suryapur', demoBanner }).boot();
    expect(doc.title).toBe(genericTitle);

    await signIn();
    expect(doc.title).toBe('Suryapur Lineage · Admin');

    root.querySelector('#tp-title-en').value = 'Suryapur Family';
    await root.querySelector('#tree-profile-form').dispatch('submit');
    await flushMicrotasks();
    expect(doc.title).toBe('Suryapur Family · Admin');
    expect(root.querySelector('h1').textContent).toBe('Suryapur Family · Admin');

    await root.querySelector('#btn-logout').dispatch('click');
    await flushMicrotasks();
    expect(doc.title).toBe(genericTitle);

    // An expired session returns to the sign-in form, so the name goes too.
    await signIn();
    expect(doc.title).toBe('Suryapur Family · Admin');
    await root.querySelector('#mod-toggle').dispatch('change');
    await flushMicrotasks();
    expect(root.querySelector('#village-login-form')).not.toBeNull();
    expect(doc.title).toBe(genericTitle);
  });

  test('Tree Profile & Ancestor Strip edits EN/HI title, focal person dropdown, strip toggle, and era caption on /mock/admin', async () => {
    const { createVillageAdminApp } = require('../public/js/admin/village-admin.js');
    const { doc, root, demoBanner } = createFakeDom();
    const client = new LocalMockClient({
      mode: 'admin',
      seedData: SEED,
      sessionStorage: createMemoryStorage(),
      storage: createMemoryStorage(),
    });

    const va = createVillageAdminApp({
      root, doc, win: { confirm: () => true, location: { reload: jest.fn() } },
      client, slug: 'mock', demoBanner,
    });
    await va.boot();

    // Demo banner mounted
    expect(demoBanner.hidden).toBe(false);
    expect(demoBanner.textContent).toContain('Demo mode');

    // Focal dropdown populated with demo persons and pre-selected to seed focal_person_id
    const focalSelect = root.querySelector('#tp-focal');
    expect(focalSelect).not.toBeNull();
    expect(focalSelect.value).toBe(SEED.focal_person_id);
    expect(focalSelect.querySelectorAll('option').length).toBe(SEED.persons.length + 1);

    // Strip starts ON -> lineage card visible with 3 demo ancestors
    const lineageCard = root.querySelector('#lineage-card');
    expect(lineageCard.hidden).toBe(false);
    expect(root.querySelectorAll('#lineage-box .lin-row')).toHaveLength(3);

    // Edit title, pick different focal person, toggle strip OFF, and save
    const newFocalId = '10000000-0000-4000-8000-000000000003';
    root.querySelector('#tp-title-en').value = 'Updated Suryapur Tree';
    root.querySelector('#tp-title-hi').value = 'अद्यतन सूर्यपुर वंशावली';
    focalSelect.value = newFocalId;
    const stripCb = root.querySelector('#tp-strip-enabled');
    stripCb.checked = false;
    await stripCb.dispatch('change');
    expect(root.querySelector('#tp-era-wrap').hidden).toBe(true);

    await root.querySelector('#tree-profile-form').dispatch('submit');
    await flushMicrotasks();

    const saved = await client.getSettings();
    expect(saved.title_en).toBe('Updated Suryapur Tree');
    expect(saved.title_hi).toBe('अद्यतन सूर्यपुर वंशावली');
    expect(saved.focal_person_id).toBe(newFocalId);
    expect(saved.ancestor_strip_enabled).toBe(false);
    expect(lineageCard.hidden).toBe(true);

    // Re-enable strip with new era caption -> lineage card becomes visible with 2 ancestors above new focal
    stripCb.checked = true;
    await stripCb.dispatch('change');
    expect(root.querySelector('#tp-era-wrap').hidden).toBe(false);
    root.querySelector('#tp-era-caption').value = '1870 – 1945';

    await root.querySelector('#tree-profile-form').dispatch('submit');
    await flushMicrotasks();

    const savedOn = await client.getSettings();
    expect(savedOn.ancestor_strip_enabled).toBe(true);
    expect(savedOn.ancestor_era_caption).toBe('1870 – 1945');
    expect(lineageCard.hidden).toBe(false);
    expect(root.querySelectorAll('#lineage-box .lin-row')).toHaveLength(2);
  });

  test('Passcode Protection disables View/Edit checkboxes until passcode is set, persists gates, and shows session-reset notice on change/clear', async () => {
    const { createVillageAdminApp } = require('../public/js/admin/village-admin.js');
    const { doc, root, demoBanner } = createFakeDom();
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    const adminClient = new LocalMockClient({
      mode: 'admin', seedData: SEED, sessionStorage: sessionStore, storage: localStore,
    });
    const visitorClient = new LocalMockClient({
      mode: 'tree', seedData: SEED, sessionStorage: sessionStore, storage: localStore,
    });

    const va = createVillageAdminApp({
      root, doc, win: { confirm: () => true, location: { reload: jest.fn() } },
      client: adminClient, slug: 'mock', demoBanner,
    });
    await va.boot();

    const pcInput = root.querySelector('#pc-input');
    const viewCb = root.querySelector('#pc-req-view');
    const editCb = root.querySelector('#pc-req-edit');
    const clearBtn = root.querySelector('#pc-clear');

    // Initially no passcode -> View/Edit ticks disabled, clear button hidden/disabled
    expect(viewCb.disabled).toBe(true);
    expect(editCb.disabled).toBe(true);
    expect(clearBtn.hidden).toBe(true);

    // Entering >=4 chars enables the View/Edit ticks so admin can set passcode + gate in one save
    pcInput.value = 'family-2026';
    await pcInput.dispatch('input');
    expect(viewCb.disabled).toBe(false);
    expect(editCb.disabled).toBe(false);

    viewCb.checked = true;
    editCb.checked = true;
    await root.querySelector('#passcode-form').dispatch('submit');
    await flushMicrotasks();

    // Confirmation banner notes visitor sessions were reset
    const okEl = root.querySelector('#pc-ok');
    expect(okEl.hidden).toBe(false);
    expect(okEl.textContent).toMatch(/sessions.*reset|reset.*sessions/i);
    expect(clearBtn.hidden).toBe(false);

    // Visitor gate is immediately locked for View
    const gate = await visitorClient.getGate();
    expect(gate.locked).toBe('view');
    expect(gate.label).toBe('Protected Vanshavali');

    // Toggle View OFF while keeping Edit ON -> persists immediately
    viewCb.checked = false;
    await viewCb.dispatch('change');
    await flushMicrotasks();

    const gateAfterToggle = await visitorClient.getGate();
    expect(gateAfterToggle.locked).toBe('edit');
    expect(gateAfterToggle.require_for_view).toBe(false);
    expect(gateAfterToggle.require_for_edit).toBe(true);

    // Clear passcode -> resets both gates and notifies of session reset
    await clearBtn.dispatch('click');
    await flushMicrotasks();

    expect(viewCb.checked).toBe(false);
    expect(editCb.checked).toBe(false);
    expect(viewCb.disabled).toBe(true);
    expect(editCb.disabled).toBe(true);
    expect(root.querySelector('#pc-ok').textContent).toMatch(/reset/i);
    expect((await visitorClient.getGate()).locked).toBeNull();
  });

  test('Moderation & Year Visibility toggles persist, show .form-error on failure, and redirect to login on 401 expiry', async () => {
    const { createVillageAdminApp } = require('../public/js/admin/village-admin.js');
    const { doc, root, demoBanner } = createFakeDom();

    let failNext = true;
    const api = {
      isMock: false,
      slug: 'suryapur',
      authStatus: jest.fn(async () => ({ authed: true, is_village_admin: true, username: 'mgr', role: 'village_admin' })),
      getSettings: jest.fn(async () => ({
        title_en: 'Suryapur',
        title_hi: null,
        focal_person_id: null,
        ancestor_strip_enabled: false,
        ancestor_era_caption: null,
        moderation_enabled: true,
        show_years_deceased: true,
        show_birth_year_living: false,
        passcode: { has_passcode: false, require_for_view: false, require_for_edit: false, passcode_version: 1 },
      })),
      setModeration: jest.fn(async (v) => {
        if (failNext) {
          failNext = false;
          throw new Error('Database temporarily unavailable');
        }
        const err = new Error('Unauthorized');
        err.status = 401;
        throw err;
      }),
      setShowYearsDeceased: jest.fn(async (v) => ({ show_years_deceased: v })),
      setShowBirthYearLiving: jest.fn(async (v) => ({ show_birth_year_living: v })),
      listPersons: jest.fn(async () => []),
      getTree: jest.fn(async () => ({ tree: {}, persons: [], relationships: [] })),
      getLineage: jest.fn(async () => ({ ancestors: [], focal: null })),
      listChanges: jest.fn(async () => []),
    };

    const va = createVillageAdminApp({ root, doc, win: { confirm: () => true }, client: api, slug: 'suryapur', demoBanner });
    await va.boot();

    // Non-401 error reverts toggle and shows .form-error
    const modToggle = root.querySelector('#mod-toggle');
    expect(modToggle.checked).toBe(true);
    modToggle.checked = false;
    await modToggle.dispatch('change');
    await flushMicrotasks();

    expect(modToggle.checked).toBe(true);
    const modErr = root.querySelector('#mod-error');
    expect(modErr.hidden).toBe(false);
    expect(modErr.classList.contains('form-error')).toBe(true);
    expect(modErr.textContent).toContain('Database temporarily unavailable');

    // Successful toggle for living birth years
    const livToggle = root.querySelector('#liv-toggle');
    livToggle.checked = true;
    await livToggle.dispatch('change');
    await flushMicrotasks();
    expect(api.setShowBirthYearLiving).toHaveBeenCalledWith(true);
    expect(livToggle.checked).toBe(true);

    // 401 expiry redirects cleanly to login view with expiry message
    modToggle.checked = false;
    await modToggle.dispatch('change');
    await flushMicrotasks();

    expect(root.querySelector('#village-login-form')).not.toBeNull();
    expect(root.querySelector('#va-error').textContent).toMatch(/expired/i);
  });

  test('Optional Ancestor Lineage editor adds/saves generations and disables save when no focal person is chosen', async () => {
    const { createVillageAdminApp } = require('../public/js/admin/village-admin.js');
    const { doc, root, demoBanner } = createFakeDom();
    const client = new LocalMockClient({
      mode: 'admin',
      seedData: SEED,
      sessionStorage: createMemoryStorage(),
      storage: createMemoryStorage(),
    });

    const va = createVillageAdminApp({
      root, doc, win: { confirm: () => true, location: { reload: jest.fn() } },
      client, slug: 'mock', demoBanner,
    });
    await va.boot();

    expect(root.querySelector('#lin-save').disabled).toBe(false);
    await root.querySelector('#lin-add').dispatch('click');
    const rows = root.querySelectorAll('#lineage-box .lin-row');
    expect(rows).toHaveLength(4);

    // Fill the new 4th ancestor row and save
    const newRowInputs = rows[3].querySelectorAll('input');
    newRowInputs[0].value = 'Keshavprasad Verma';
    await newRowInputs[0].dispatch('input');
    await root.querySelector('#lin-save').dispatch('click');
    await flushMicrotasks();

    expect(root.querySelector('#lin-ok').hidden).toBe(false);
    const updatedLineage = await client.getLineage();
    expect(updatedLineage.ancestors).toHaveLength(4);
    expect(updatedLineage.ancestors[3].name_en).toBe('Keshavprasad Verma');

    // Clear focal person -> Save lineage disables cleanly with guidance
    root.querySelector('#tp-focal').value = '';
    await root.querySelector('#tree-profile-form').dispatch('submit');
    await flushMicrotasks();
    expect(root.querySelector('#lin-save').disabled).toBe(true);
    expect(root.querySelector('#lineage-box').textContent).toMatch(/Select a focal person/i);
  });
});

describe('Phase D3: Structured Moderation Queue, People Manager & Attributed History', () => {
  test('Moderation Queue uses structured Edit & approve form (no raw JSON textarea), prefills merged before+proposed fields, and refreshes People + Lineage on approve', async () => {
    const { createVillageAdminApp } = require('../public/js/admin/village-admin.js');
    const { doc, root, demoBanner } = createFakeDom();
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    const visitorClient = new LocalMockClient({
      mode: 'tree', seedData: SEED, sessionStorage: sessionStore, storage: localStore,
    });
    const adminClient = new LocalMockClient({
      mode: 'admin', seedData: SEED, sessionStorage: sessionStore, storage: localStore,
    });

    const targetPerson = SEED.persons.find((p) => p.id === SEED.focal_person_id);
    // Submit a public update via visitor client (with moderation ON -> pending queue)
    const pending = await visitorClient.submitChange({
      op_type: 'update',
      entity: 'person',
      target_id: targetPerson.id,
      payload: { name_en: 'Raghavendra Prasad Verma', spouse_en: 'Savitri Devi Verma' },
      submitter_note: 'Corrected full name',
    });
    expect(pending.status).toBe('pending');

    const getLineageSpy = jest.spyOn(adminClient, 'getLineage');
    const va = createVillageAdminApp({
      root, doc, win: { confirm: () => true, location: { reload: jest.fn() } },
      client: adminClient, slug: 'mock', demoBanner,
    });
    await va.boot();
    getLineageSpy.mockClear();

    // No raw JSON textarea anywhere in queue
    expect(root.querySelector('#queue-box .q-payload')).toBeNull();
    expect(root.querySelector('#queue-box .q-raw')).toBeNull();

    // Click "Edit & approve" -> opens structured person form prefilled with merged before + proposed fields
    const editApproveBtn = root.querySelector('#queue-box [data-q-edit]');
    expect(editApproveBtn).not.toBeNull();
    await editApproveBtn.dispatch('click');
    await flushMicrotasks();

    const editForm = root.querySelector('#queue-box .q-edit-form');
    expect(editForm).not.toBeNull();
    // Proposed fields win over before; untouched before fields stay prefilled
    expect(editForm.querySelector('[name="name_en"]').value).toBe('Raghavendra Prasad Verma');
    expect(editForm.querySelector('[name="spouse_en"]').value).toBe('Savitri Devi Verma');
    expect(editForm.querySelector('[name="name_hi"]').value).toBe(targetPerson.name_hi || '');
    expect(editForm.querySelector('[name="birth_year"]').value).toBe(String(targetPerson.birth_year));

    // Admin refines name_en and adds admin notes, then submits structured form
    editForm.querySelector('[name="name_en"]').value = 'Raghavendra P. Verma';
    editForm.querySelector('[name="notes"]').value = 'Verified with family records';
    await editForm.dispatch('submit');
    await flushMicrotasks();

    // Queue cleared, People list + focal dropdown + Lineage all refreshed immediately
    expect(root.querySelectorAll('#queue-box .q-card')).toHaveLength(0);
    expect(root.querySelector('#people-box').textContent).toContain('Raghavendra P. Verma');
    expect(root.querySelector('#tp-focal').textContent).toContain('Raghavendra P. Verma');
    expect(getLineageSpy).toHaveBeenCalled();

    const updatedTree = await adminClient.getTree();
    const savedPerson = updatedTree.persons.find((p) => p.id === targetPerson.id);
    expect(savedPerson.name_en).toBe('Raghavendra P. Verma');
    expect(savedPerson.spouse_en).toBe('Savitri Devi Verma');
    expect(savedPerson.notes).toBe('Verified with family records');
  });

  test('People Manager supports Add Person, cycle-safe Re-parent, spouse+name search, parent/generation metadata, filtered count, and preserves filter & scroll on save', async () => {
    const { createVillageAdminApp } = require('../public/js/admin/village-admin.js');
    const { doc, root, demoBanner } = createFakeDom();
    const client = new LocalMockClient({
      mode: 'admin',
      seedData: SEED,
      sessionStorage: createMemoryStorage(),
      storage: createMemoryStorage(),
    });

    const va = createVillageAdminApp({
      root, doc, win: { confirm: () => true, location: { reload: jest.fn() } },
      client, slug: 'mock', demoBanner,
    });
    await va.boot();

    // Displays parent name and generation badge on rows
    const peopleText = root.querySelector('#people-box').textContent;
    expect(peopleText).toMatch(/Gen \d+/);
    expect(peopleText).toContain('Parent:');

    // Search matches spouse name and updates filtered count
    const filterInput = root.querySelector('#people-filter');
    const spouseTarget = SEED.persons.find((p) => p.spouse_en);
    filterInput.value = spouseTarget.spouse_en.split(' ')[0];
    await filterInput.dispatch('input');

    const visibleRows = root.querySelectorAll('#people-box .people-row').filter((r) => !r.hidden);
    expect(visibleRows.length).toBeGreaterThanOrEqual(1);
    expect(visibleRows.some((r) => r.textContent.includes(spouseTarget.name_en))).toBe(true);
    const filteredCountEl = root.querySelector('#people-filtered-count');
    expect(filteredCountEl).not.toBeNull();
    expect(filteredCountEl.textContent).toContain(`${visibleRows.length} of ${SEED.persons.length}`);

    // Set scrollTop, open Edit on the matching person, save, and verify filter + scrollTop are preserved
    const listEl = root.querySelector('#people-box .people-list');
    listEl.scrollTop = 145;
    await listEl.dispatch('scroll');

    const editBtn = visibleRows[0].querySelector('[data-edit]');
    await editBtn.dispatch('click');
    await flushMicrotasks();

    const notesEl = root.querySelector('#pe-notes');
    notesEl.value = 'Preserved filter check';
    await root.querySelector('#people-edit-form').dispatch('submit');
    await flushMicrotasks();

    expect(root.querySelector('#people-filter').value).toBe(spouseTarget.spouse_en.split(' ')[0]);
    expect(root.querySelector('#people-box .people-list').scrollTop).toBe(145);

    // Clear filter and test Add Person directly from Village Admin
    const fAfter = root.querySelector('#people-filter');
    fAfter.value = '';
    await fAfter.dispatch('input');

    const addBtn = root.querySelector('#btn-add-person');
    expect(addBtn).not.toBeNull();
    await addBtn.dispatch('click');
    await flushMicrotasks();

    const addForm = root.querySelector('#people-add-form');
    expect(addForm).not.toBeNull();
    addForm.querySelector('#pe-name_en').value = 'Aarav Verma';
    addForm.querySelector('#pe-parent').value = SEED.focal_person_id;
    await addForm.dispatch('submit');
    await flushMicrotasks();

    const afterAddTree = await client.getTree();
    const added = afterAddTree.persons.find((p) => p.name_en === 'Aarav Verma');
    expect(added).toBeDefined();
    expect(afterAddTree.relationships.some((r) => r.parent_id === SEED.focal_person_id && r.child_id === added.id)).toBe(true);
    expect(root.querySelector('#people-box').textContent).toContain('Aarav Verma');

    // Re-parent Aarav Verma to a different parent directly in People Manager
    const newParent = SEED.persons.find((p) => p.id !== SEED.focal_person_id && p.id !== added.id);
    const reparentBtn = root.querySelector(`#people-box [data-reparent="${added.id}"]`);
    expect(reparentBtn).not.toBeNull();
    await reparentBtn.dispatch('click');
    await flushMicrotasks();

    const reparentSelect = root.querySelector('#people-box .reparent-select');
    expect(reparentSelect).not.toBeNull();
    // Self must not be an option
    expect(reparentSelect.querySelectorAll('option').some((o) => o.value === added.id)).toBe(false);
    reparentSelect.value = newParent.id;
    await root.querySelector('#people-box .reparent-form').dispatch('submit');
    await flushMicrotasks();

    const afterReparent = await client.getTree();
    expect(afterReparent.relationships.some((r) => r.parent_id === newParent.id && r.child_id === added.id)).toBe(true);
    expect(afterReparent.relationships.some((r) => r.parent_id === SEED.focal_person_id && r.child_id === added.id)).toBe(false);
  });

  test('History supports cursor pagination ("Load more"), resolved_by attribution, distinct badges, Rejected filter tab, and delegated Revert refreshing People + Lineage', async () => {
    const { createVillageAdminApp } = require('../public/js/admin/village-admin.js');
    const { doc, root, demoBanner } = createFakeDom();

    const page1Applied = [
      {
        id: 'chg-admin-1',
        op_type: 'update',
        entity: 'person',
        target_id: 'p-1',
        status: 'applied',
        client_token: null,
        resolved_by: 'adm-1',
        resolved_by_username: 'suryapur_admin',
        payload: { name_en: 'Devendra Verma' },
        before_snapshot: { name_en: 'Dev Verma' },
        after_snapshot: { name_en: 'Devendra Verma' },
        submitted_at: '2026-12-31T10:00:00.000Z',
        resolved_at: '2026-12-31T10:00:00.000Z',
      },
      {
        id: 'chg-pub-2',
        op_type: 'update',
        entity: 'person',
        target_id: 'p-1',
        status: 'applied',
        client_token: '11111111-1111-4111-8111-111111111111',
        resolved_by: 'adm-2',
        resolved_by_username: 'chief_curator',
        payload: { birth_year: 1948 },
        before_snapshot: { name_en: 'Devendra Verma', birth_year: 1949 },
        after_snapshot: { name_en: 'Devendra Verma', birth_year: 1948 },
        submitted_at: '2026-12-31T09:00:00.000Z',
        resolved_at: '2026-12-31T09:05:00.000Z',
      },
    ];
    const page2Applied = [
      {
        id: 'chg-rev-audit-3',
        op_type: 'update',
        entity: 'person',
        target_id: 'p-1',
        status: 'applied',
        client_token: null,
        resolved_by: 'adm-2',
        resolved_by_username: 'chief_curator',
        payload: { reverted_change_id: 'chg-old-0' },
        before_snapshot: { name_en: 'Bad Name' },
        after_snapshot: { name_en: 'Dev Verma' },
        submitted_at: '2026-12-31T08:00:00.000Z',
        resolved_at: '2026-12-31T08:00:00.000Z',
      },
    ];
    const rejectedItems = [
      {
        id: 'chg-rej-4',
        op_type: 'update',
        entity: 'person',
        target_id: 'p-1',
        status: 'rejected',
        client_token: '22222222-2222-4222-8222-222222222222',
        resolved_by: 'adm-1',
        resolved_by_username: 'suryapur_admin',
        payload: { name_en: 'Spam Name' },
        submitted_at: '2026-12-31T07:00:00.000Z',
        resolved_at: '2026-12-31T07:10:00.000Z',
      },
    ];

    const api = {
      isMock: false,
      slug: 'suryapur',
      authStatus: jest.fn(async () => ({ authed: true, is_village_admin: true, username: 'suryapur_admin', role: 'village_admin' })),
      getSettings: jest.fn(async () => ({
        title_en: 'Suryapur Vanshavali',
        title_hi: null,
        focal_person_id: 'p-1',
        ancestor_strip_enabled: true,
        ancestor_era_caption: null,
        moderation_enabled: true,
        show_years_deceased: true,
        show_birth_year_living: false,
        passcode: { has_passcode: false, require_for_view: false, require_for_edit: false, passcode_version: 1 },
      })),
      getTree: jest.fn(async () => ({
        tree: { id: 't-1', title_en: 'Suryapur Vanshavali' },
        persons: [{ id: 'p-1', name_en: 'Devendra Verma', gender: 'M', deceased: false }],
        relationships: [],
      })),
      listPersons: jest.fn(async () => [{ id: 'p-1', name_en: 'Devendra Verma', gender: 'M', deceased: false }]),
      getLineage: jest.fn(async () => ({ ancestors: [], focal: { id: 'p-1', name_en: 'Devendra Verma' } })),
      listChangesPage: jest.fn(async (status, opts = {}) => {
        if (status === 'pending') return { items: [], next_cursor: null };
        if (status === 'applied') {
          if (!opts.cursor) return { items: page1Applied, next_cursor: 'cur-page-2' };
          if (opts.cursor === 'cur-page-2') return { items: page2Applied, next_cursor: null };
        }
        if (status === 'reverted') return { items: [], next_cursor: null };
        if (status === 'rejected') return { items: rejectedItems, next_cursor: null };
        return { items: [], next_cursor: null };
      }),
      revert: jest.fn(async (id) => ({ id, status: 'reverted', skipped_relationships: 0 })),
    };

    const va = createVillageAdminApp({ root, doc, win: { confirm: () => true }, client: api, slug: 'suryapur', demoBanner });
    await va.boot();

    // First page shows attribution and distinct badges for direct admin edit vs approved public edit
    const histText = root.querySelector('#history-box').textContent;
    expect(histText).toContain('by suryapur_admin');
    expect(histText).toContain('by chief_curator');
    expect(histText).toMatch(/admin edit/i);
    expect(histText).toMatch(/approved public/i);

    // Cursor pagination: "Load more" fetches next_cursor and appends revert audit row with Revert badge
    const loadMoreBtn = root.querySelector('#history-load-more');
    expect(loadMoreBtn).not.toBeNull();
    expect(loadMoreBtn.hidden).toBe(false);
    await loadMoreBtn.dispatch('click');
    await flushMicrotasks();

    expect(api.listChangesPage).toHaveBeenCalledWith('applied', expect.objectContaining({ cursor: 'cur-page-2' }));
    expect(root.querySelectorAll('#history-box .h-card')).toHaveLength(3);
    const revertAuditCard = root.querySelectorAll('#history-box .h-card')[2];
    expect(revertAuditCard.textContent).toMatch(/revert/i);
    expect(revertAuditCard.textContent).toContain('by chief_curator');
    // No more pages -> Load more hidden
    expect(root.querySelector('#history-load-more')).toBeNull();

    // Delegated click listener check: individual [data-revert] buttons have 0 direct click listeners
    const firstRevertBtn = root.querySelector('#history-box [data-revert="chg-admin-1"]');
    expect(firstRevertBtn).not.toBeNull();
    expect(firstRevertBtn._getListeners('click')).toHaveLength(0);

    // Clicking [data-revert] triggers delegated revert and refreshes People + Lineage
    api.getTree.mockClear();
    api.getLineage.mockClear();
    await firstRevertBtn.dispatch('click');
    await flushMicrotasks();

    expect(api.revert).toHaveBeenCalledWith('chg-admin-1');
    expect(api.getTree).toHaveBeenCalled();
    expect(api.getLineage).toHaveBeenCalled();

    // Switch to Rejected filter tab -> displays rejected change with admin attribution and Rejected badge
    const rejTab = root.querySelector('#history-box [data-history-tab="rejected"]');
    expect(rejTab).not.toBeNull();
    await rejTab.dispatch('click');
    await flushMicrotasks();

    expect(api.listChangesPage).toHaveBeenCalledWith('rejected', expect.any(Object));
    const rejCards = root.querySelectorAll('#history-box .h-card');
    expect(rejCards).toHaveLength(1);
    expect(rejCards[0].textContent).toContain('by suryapur_admin');
    expect(rejCards[0].textContent).toMatch(/rejected/i);
    expect(rejCards[0].querySelector('[data-revert]')).toBeNull();
  });
});
