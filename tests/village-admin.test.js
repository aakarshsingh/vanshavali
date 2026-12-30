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
