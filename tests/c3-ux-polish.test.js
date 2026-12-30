const fs = require('fs');
const path = require('path');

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
  let rest = atom;
  const attrRe = /\[([^\]=]+)(?:="((?:\\.|[^"\\])*)")?\]/g;
  let m;
  while ((m = attrRe.exec(rest)) !== null) {
    const attrName = m[1];
    const expected = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : null;
    const actual = el.attributes[attrName];
    if (actual === undefined || actual === null) return false;
    if (expected !== null && String(actual) !== expected) return false;
  }
  const base = rest.replace(/\[[^\]]+\]/g, '');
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

function matchesSimpleSelector(el, sel) {
  const s = sel.trim();
  if (!s) return false;
  if (s.includes(',')) return s.split(',').some((p) => matchesSimpleSelector(el, p));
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

function createFakeElement(tag, ownerDoc) {
  const listeners = new Map();
  let innerHtmlWrites = 0;
  let textVal = '';
  const el = {
    tagName: String(tag).toUpperCase(),
    id: '',
    className: '',
    type: '',
    value: '',
    placeholder: '',
    title: '',
    hidden: false,
    inert: false,
    disabled: false,
    open: false,
    offsetWidth: 180,
    offsetHeight: 140,
    attributes: {},
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    ownerDocument: ownerDoc,
    get innerHtmlWrites() { return innerHtmlWrites; },
    get innerHTML() { return textVal; },
    set innerHTML(v) {
      innerHtmlWrites += 1;
      textVal = String(v);
      this.children = [];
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
      if (k === 'title') this.title = val;
      if (k === 'placeholder') this.placeholder = val;
      if (k === 'hidden') this.hidden = true;
      if (k === 'inert') this.inert = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = val;
      }
    },
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className || null;
      return this.attributes[k] !== undefined ? this.attributes[k] : null;
    },
    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k);
    },
    removeAttribute(k) {
      delete this.attributes[k];
      if (k === 'hidden') this.hidden = false;
      if (k === 'inert') this.inert = false;
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      this.children.push(child);
      child.parentNode = this;
      return child;
    },
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    },
    removeChild(child) {
      this.children = this.children.filter((c) => c !== child);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const evt = {
        target: this,
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      for (const fn of (listeners.get(evt.type) || [])) fn(evt);
      return true;
    },
    focus() { ownerDoc.activeElement = this; },
    blur() {},
    reset() {},
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSimpleSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      (function walk(node) {
        for (const c of node.children) {
          if (matchesSimpleSelector(c, sel)) out.push(c);
          walk(c);
        }
      })(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    getBoundingClientRect() {
      return { left: 10, right: 190, top: 10, bottom: 54, width: 180, height: 44 };
    },
  };
  el.classList = makeClassList(el);
  return el;
}

function installFakeDom() {
  const docListeners = new Map();
  const doc = {
    readyState: 'loading',
    activeElement: null,
    documentElement: { lang: 'en', clientWidth: 1280, clientHeight: 800 },
    createElement(tag) { return createFakeElement(tag, doc); },
    createElementNS(ns, tag) { return createFakeElement(tag, doc); },
    getElementById(id) { return doc.body.querySelector(`#${id}`); },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const evt = { preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of (docListeners.get(evt.type) || [])) fn(evt);
    },
  };
  doc.body = createFakeElement('body', doc);

  global.document = doc;
  global.window = global;
  global.window.innerWidth = 1280;
  global.window.innerHeight = 800;
  global.window.location = { pathname: '/mock' };
  global.CSS = {
    escape: (val) => String(val).replace(/([^\w-])/g, '\\$1'),
  };
  return doc;
}

function loadClassicScript(relPath) {
  const full = path.join(__dirname, '..', relPath);
  const src = fs.readFileSync(full, 'utf8');
  (0, eval)(src);
}

describe('Phase C3: HTML initial state, ARIA labels, Help popover, Export spacing, and History docking', () => {
  test('public/index.html prevents Add/empty-hint flash, includes loading/error UI, aria-labels, help close button, and inert on closed drawers', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');

    // Body starts locked and #empty-hint starts hidden to prevent initial flash
    expect(html).toMatch(/<body[^>]*class="[^"]*\blocked\b/);
    expect(html).toMatch(/id="empty-hint"[^>]*hidden/);

    // Loading state and network-error banner with Retry button
    expect(html).toContain('id="tree-loading"');
    expect(html).toContain('id="error-banner"');
    expect(html).toContain('id="btn-retry-load"');

    // Help popover covers touch + desktop gestures, has explicit close button, and marks edit-only steps
    expect(html).toContain('id="btn-help-close"');
    expect(html).toMatch(/pinch|touch/i);
    expect(html).toContain('help-edit-only');

    // Icon buttons have aria-label
    expect(html).toMatch(/id="btn-help"[^>]*aria-label=/);
    expect(html).toMatch(/id="btn-history"[^>]*aria-label=/);
    expect(html).toMatch(/id="btn-minimap"[^>]*aria-label=/);
    expect(html).toMatch(/id="sidebar-close"[^>]*aria-label=/);

    // Closed drawers have inert initially
    expect(html).toMatch(/<aside[^>]*id="sidebar"[^>]*inert/);
    expect(html).toMatch(/<div[^>]*id="history-panel"[^>]*inert/);
    expect(html).toMatch(/<section[^>]*id="person-sheet"[^>]*inert/);

    // History panel lives inside <main> so it never occludes the top toolbar
    expect(html).toMatch(/<main>[\s\S]*id="history-panel"[\s\S]*<\/main>/);
  });

  test('public/css/main.css styles loading/error banner, hides edit-only help when locked, spaces export radios, and docks history below toolbar', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'public/css/main.css'), 'utf8');
    expect(css).toContain('#tree-loading');
    expect(css).toContain('#error-banner');
    expect(css).toMatch(/body\.locked\s+#help-popover\s+\.help-edit-only/);
    expect(css).toMatch(/#export-dialog\s+fieldset[\s\S]*?flex-direction:\s*column/);
    expect(css).toMatch(/#history-panel[\s\S]*?position:\s*absolute/);
  });
});

describe('Phase C3: i18n.js bilingual EN/HI UI localization', () => {
  beforeEach(() => {
    installFakeDom();
  });

  afterEach(() => {
    delete global.i18n;
  });

  test('switches core toolbar, search, help, and export dialog labels between EN and HI cleanly', () => {
    const { t, applyI18n } = require('../public/js/i18n.js');

    const doc = document;
    const searchInput = doc.createElement('input');
    searchInput.id = 'search-input';
    searchInput.setAttribute('data-i18n-placeholder', 'search_placeholder');
    const addLabel = doc.createElement('span');
    addLabel.setAttribute('data-i18n', 'add_short');
    const exportTitle = doc.createElement('h3');
    exportTitle.setAttribute('data-i18n', 'export_heading');
    const helpBtn = doc.createElement('button');
    helpBtn.id = 'btn-help';
    helpBtn.setAttribute('data-i18n-title', 'help_title');
    helpBtn.setAttribute('data-i18n-aria', 'help_title');
    const retryBtn = doc.createElement('button');
    retryBtn.id = 'btn-retry-load';
    retryBtn.setAttribute('data-i18n', 'retry');

    doc.body.append(searchInput, addLabel, exportTitle, helpBtn, retryBtn);

    applyI18n('hi', doc);
    expect(doc.documentElement.lang).toBe('hi');
    expect(searchInput.placeholder).toBe(t('search_placeholder', 'hi'));
    expect(searchInput.placeholder).not.toBe(t('search_placeholder', 'en'));
    expect(addLabel.textContent).toBe(t('add_short', 'hi'));
    expect(exportTitle.textContent).toBe(t('export_heading', 'hi'));
    expect(helpBtn.getAttribute('aria-label')).toBe(t('help_title', 'hi'));
    expect(retryBtn.textContent).toBe(t('retry', 'hi'));

    applyI18n('en', doc);
    expect(doc.documentElement.lang).toBe('en');
    expect(addLabel.textContent).toBe('Add');
    expect(exportTitle.textContent).toBe('Export');
    expect(retryBtn.textContent).toBe('Retry');
  });
});

describe('Phase C3: Loading state, network error Retry banner, and Help popover controls', () => {
  beforeEach(() => {
    installFakeDom();
  });

  test('displays Retry banner on network error without flashing empty-hint, and recovers on Retry click', async () => {
    const doc = document;
    const loading = doc.createElement('div');
    loading.id = 'tree-loading';
    loading.hidden = false;
    const errBanner = doc.createElement('div');
    errBanner.id = 'error-banner';
    errBanner.hidden = true;
    const errMsg = doc.createElement('span');
    errMsg.id = 'error-banner-msg';
    const retryBtn = doc.createElement('button');
    retryBtn.id = 'btn-retry-load';
    errBanner.append(errMsg, retryBtn);
    const emptyHint = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
    emptyHint.id = 'empty-hint';
    emptyHint.hidden = true;
    emptyHint.style.display = 'none';
    doc.body.append(loading, errBanner, emptyHint);

    const { resetStore } = require('../public/js/store.js');
    const { loadVillage } = require('../public/js/main.js');
    resetStore();

    const failingClient = {
      isMock: false,
      getGate: jest.fn().mockResolvedValue({ locked: null }),
      getSettings: jest.fn().mockResolvedValue({ moderation_enabled: false }),
      authStatus: jest.fn().mockResolvedValue({ is_village_admin: false }),
      getTree: jest.fn()
        .mockRejectedValueOnce(new Error('Offline'))
        .mockResolvedValueOnce({
          tree: { id: 't1', title_en: 'Suryapur Vanshavali' },
          persons: [{ id: 'p1', name_en: 'Hariprasad Verma' }],
          relationships: [],
        }),
    };

    const firstOk = await loadVillage(failingClient);
    expect(firstOk).toBe(false);
    expect(loading.hidden).toBe(true);
    expect(errBanner.hidden).toBe(false);
    expect(emptyHint.hidden).toBe(true);

    const secondOk = await loadVillage(failingClient);
    expect(secondOk).toBe(true);
    expect(loading.hidden).toBe(true);
    expect(errBanner.hidden).toBe(true);
    expect(emptyHint.hidden).toBe(true);
  });

  test('Help popover closes via explicit close button and hides edit-only steps when locked', () => {
    const doc = document;
    const helpBtn = doc.createElement('button');
    helpBtn.id = 'btn-help';
    const pop = doc.createElement('div');
    pop.id = 'help-popover';
    pop.hidden = true;
    const closeBtn = doc.createElement('button');
    closeBtn.id = 'btn-help-close';
    const editStep = doc.createElement('li');
    editStep.className = 'help-edit-only';
    pop.append(closeBtn, editStep);
    doc.body.append(helpBtn, pop);

    const { wireHelp, syncHelpVisibility } = require('../public/js/main.js');
    wireHelp();

    syncHelpVisibility(true);
    expect(editStep.hidden).toBe(true);

    helpBtn.dispatchEvent({ type: 'click' });
    expect(pop.hidden).toBe(false);

    closeBtn.dispatchEvent({ type: 'click' });
    expect(pop.hidden).toBe(true);

    syncHelpVisibility(false);
    expect(editStep.hidden).toBe(false);
  });
});

describe('Phase C3: Version History redaction filtering, human-readable labels, and inert toggling', () => {
  beforeEach(() => {
    installFakeDom();
  });

  afterEach(() => {
    delete global.api;
    delete global.historyPanel;
    delete global.i18n;
  });

  test('filters out empty-after-redaction update rows, formats Male/Female and Living/Deceased labels, and toggles inert', async () => {
    const panel = document.createElement('div');
    panel.id = 'history-panel';
    panel.hidden = true;
    panel.setAttribute('inert', '');
    document.body.appendChild(panel);

    global.window.__state = { lang: 'en' };
    global.api = {
      appliedChanges: jest.fn().mockResolvedValue([
        {
          id: 'c-redacted',
          op_type: 'update',
          entity: 'person',
          status: 'applied',
          resolved_at: '2026-01-01T10:00:00.000Z',
          summary: {
            type: 'update',
            identity: { name_en: 'Hidden Notes Edit' },
            changed: {},
          },
        },
        {
          id: 'c-skip-only',
          op_type: 'update',
          entity: 'person',
          status: 'applied',
          resolved_at: '2026-01-01T10:05:00.000Z',
          summary: {
            type: 'update',
            identity: { name_en: 'Coords Only' },
            changed: { x_pos: { from: 10, to: 20 } },
          },
        },
        {
          id: 'c-human',
          op_type: 'update',
          entity: 'person',
          status: 'applied',
          resolved_at: '2026-01-01T10:10:00.000Z',
          summary: {
            type: 'update',
            identity: { name_en: 'Asha Verma' },
            changed: {
              gender: { from: 'M', to: 'F' },
              deceased: { from: false, to: true },
            },
          },
        },
      ]),
    };

    loadClassicScript('public/js/history.js');
    await window.historyPanel.open();

    expect(panel.hidden).toBe(false);
    expect(panel.inert).toBe(false);

    const items = panel.querySelectorAll('.h-item');
    expect(items.length).toBe(1);
    const text = items[0].textContent;
    expect(text).toContain('Asha Verma');
    expect(text).toContain('Male');
    expect(text).toContain('Female');
    expect(text).toContain('Living');
    expect(text).toContain('Deceased');
    expect(text).not.toContain('Hidden Notes Edit');
    expect(text).not.toContain('Coords Only');

    // Switching language to HI refreshes open history labels cleanly
    global.window.__state = { lang: 'hi' };
    window.historyPanel.refreshLang();
    const hiText = panel.querySelector('.h-item').textContent;
    expect(hiText).toContain('पुरुष');
    expect(hiText).toContain('महिला');
    expect(hiText).toContain('जीवित');
    expect(hiText).toContain('दिवंगत');

    window.historyPanel.close();
    expect(panel.hidden).toBe(true);
    expect(panel.inert).toBe(true);
  });
});

describe('Phase C3: Closed drawers (#sidebar and #person-sheet) toggle inert cleanly', () => {
  beforeEach(() => {
    installFakeDom();
  });

  afterEach(() => {
    delete global.openEdit;
    delete global.openNew;
    delete global.closeSidebar;
    delete global.openBottomSheet;
    delete global.closeBottomSheet;
  });

  test('sidebar.js clears inert on open and restores inert on close', () => {
    const doc = document;
    const sidebar = doc.createElement('aside');
    sidebar.id = 'sidebar';
    sidebar.setAttribute('aria-hidden', 'true');
    sidebar.setAttribute('inert', '');
    const title = doc.createElement('h2');
    title.id = 'sidebar-title';
    const form = doc.createElement('form');
    form.id = 'person-form';
    const nameEn = doc.createElement('input');
    nameEn.id = 'f-name-en';
    const btnDelete = doc.createElement('button');
    btnDelete.id = 'btn-delete';
    form.append(nameEn, btnDelete);
    sidebar.append(title, form);
    doc.body.appendChild(sidebar);

    const { resetStore, setState } = require('../public/js/store.js');
    const { openNew, closeSidebar } = require('../public/js/sidebar.js');
    resetStore();
    setState({ locked: false, isMock: true, persons: [], relationships: [] });

    expect(sidebar.inert).toBe(true);
    openNew(null);
    expect(sidebar.inert).toBe(false);
    expect(sidebar.hasAttribute('inert')).toBe(false);

    closeSidebar();
    expect(sidebar.inert).toBe(true);
    expect(sidebar.hasAttribute('inert')).toBe(true);
  });

  test('bottom-sheet.js clears inert on open and restores inert on close', () => {
    const doc = document;
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'tree-svg';
    const backdrop = doc.createElement('div');
    backdrop.id = 'bottom-sheet-backdrop';
    backdrop.hidden = true;
    const sheet = doc.createElement('section');
    sheet.id = 'person-sheet';
    sheet.hidden = true;
    sheet.setAttribute('inert', '');
    doc.body.append(svg, backdrop, sheet);

    const { resetStore, setState } = require('../public/js/store.js');
    const { openBottomSheet, closeBottomSheet } = require('../public/js/bottom-sheet.js');
    resetStore();
    setState({
      locked: true,
      lang: 'en',
      persons: [{ id: 'p1', name_en: 'Hariprasad Verma' }],
      relationships: [],
    });

    expect(sheet.inert).toBe(true);
    openBottomSheet('p1');
    expect(sheet.inert).toBe(false);
    expect(sheet.hasAttribute('inert')).toBe(false);

    closeBottomSheet();
    expect(sheet.inert).toBe(true);
    expect(sheet.hasAttribute('inert')).toBe(true);
  });
});
