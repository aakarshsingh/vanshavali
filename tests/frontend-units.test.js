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

function matchesAtom(el, atom) {
  if (!el || !el.tagName) return false;
  let rest = atom;
  if (rest.endsWith(':checked')) {
    if (!el.checked) return false;
    rest = rest.slice(0, -':checked'.length);
  }
  const attrRe = /\[([^\]=]+)(?:="((?:\\.|[^"\\])*)")?\]/g;
  let m;
  while ((m = attrRe.exec(rest)) !== null) {
    const attrName = m[1];
    const expected = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : null;
    const actual = attrName === 'name'
      ? (el.name || el.attributes.name)
      : (attrName === 'value' ? (el.value !== undefined ? String(el.value) : el.attributes.value) : el.attributes[attrName]);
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

function createFakeElement(tag, ownerDoc) {
  const listeners = new Map();
  let innerHtmlWrites = 0;
  let textVal = '';
  const el = {
    tagName: String(tag).toUpperCase(),
    id: '',
    className: '',
    name: '',
    type: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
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
    get firstChild() { return this.children[0] || null; },
    get nextElementSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 ? (this.parentNode.children[idx + 1] || null) : null;
    },
    setAttribute(k, v) {
      const val = String(v);
      this.attributes[k] = val;
      if (k === 'id') this.id = val;
      if (k === 'class') this.className = val;
      if (k === 'name') this.name = val;
      if (k === 'type') this.type = val;
      if (k === 'value') this.value = val;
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
    removeAttribute(k) {
      delete this.attributes[k];
      if (k === 'hidden') this.hidden = false;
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
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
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
    blur() { this.dispatchEvent({ type: 'blur' }); },
    reset() {},
    showModal() { this.open = true; },
    show() { this.open = true; },
    close() { this.open = false; this.dispatchEvent({ type: 'close' }); },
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
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    getBoundingClientRect() { return { left: 10, right: 100, top: 10, bottom: 40, width: 90, height: 30 }; },
    getContext() { return null; },
  };
  el.classList = makeClassList(el);
  return el;
}

function createFakeDocument() {
  const docListeners = new Map();
  const doc = {
    readyState: 'loading',
    activeElement: null,
    fonts: { ready: Promise.resolve() },
    createElement(tag) { return createFakeElement(tag, doc); },
    createElementNS(ns, tag) { return createFakeElement(tag, doc); },
    getElementById(id) {
      return doc.body.querySelector(`#${id}`);
    },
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
  return doc;
}

function installFakeDom() {
  const doc = createFakeDocument();
  global.document = doc;
  global.window = global;
  global.window.location = { pathname: '/mock' };
  global.Event = class FakeEvent {
    constructor(type, opts = {}) {
      this.type = type;
      Object.assign(this, opts);
    }
  };
  global.CSS = {
    escape: (val) => String(val).replace(/([^\w-])/g, '\\$1'),
  };
  return doc;
}

function loadClassicScript(relPath) {
  const full = path.join(__dirname, '..', relPath);
  const src = fs.readFileSync(full, 'utf8');
  // Indirect eval executes classic scripts in global scope just like <script src="...">
  (0, eval)(src);
}

describe('Phase C1: transliterate.js', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    installFakeDom();
  });

  afterEach(() => {
    jest.useRealTimers();
    delete global.attachTransliterate;
  });

  test('triggers on input (not keyup), respects isComposing, and ignores Tab/arrow keys without clearing chips', async () => {
    const { attachTransliterate } = require('../public/js/transliterate.js');
    const wrap = document.createElement('div');
    const input = document.createElement('input');
    const chips = document.createElement('div');
    const output = document.createElement('input');
    wrap.append(input, chips);
    document.body.appendChild(wrap);

    const translit = jest.fn().mockResolvedValue({ options: ['राजेश', 'राजेश्वरी'] });
    attachTransliterate(input, output, { isMock: false, translit });

    // keyup alone must not fetch
    input.value = 'Rajesh';
    input.dispatchEvent({ type: 'keyup', key: 'h' });
    jest.advanceTimersByTime(1000);
    expect(translit).not.toHaveBeenCalled();

    // IME composing input must not fetch
    input.dispatchEvent({ type: 'input', isComposing: true });
    jest.advanceTimersByTime(1000);
    expect(translit).not.toHaveBeenCalled();

    // Real input fetches after debounce
    input.dispatchEvent({ type: 'input', isComposing: false });
    jest.advanceTimersByTime(600);
    await Promise.resolve();
    await Promise.resolve();

    expect(translit).toHaveBeenCalledTimes(1);
    expect(translit).toHaveBeenCalledWith('Rajesh');
    expect(output.value).toBe('राजेश');
    expect(chips.querySelectorAll('.chip').length).toBe(1);

    // Tab / arrow keyup or trailing-space input with unchanged trimmed value must NOT clear chips or re-fetch
    input.dispatchEvent({ type: 'keyup', key: 'Tab' });
    input.dispatchEvent({ type: 'keyup', key: 'ArrowLeft' });
    input.value = 'Rajesh ';
    input.dispatchEvent({ type: 'input', isComposing: false });
    jest.advanceTimersByTime(600);
    expect(translit).toHaveBeenCalledTimes(1);
    expect(chips.querySelectorAll('.chip').length).toBe(1);
  });

  test('monotonic sequence ID drops stale out-of-order async responses', async () => {
    const { attachTransliterate } = require('../public/js/transliterate.js');
    const wrap = document.createElement('div');
    const input = document.createElement('input');
    const chips = document.createElement('div');
    const output = document.createElement('input');
    wrap.append(input, chips);
    document.body.appendChild(wrap);

    const pending = [];
    const translit = jest.fn((text) => new Promise((resolve) => {
      pending.push({ text, resolve });
    }));
    attachTransliterate(input, output, { isMock: false, translit });

    input.value = 'Ram';
    input.dispatchEvent({ type: 'input', isComposing: false });
    jest.advanceTimersByTime(600);
    expect(pending.length).toBe(1);

    input.value = 'Ramesh';
    input.dispatchEvent({ type: 'input', isComposing: false });
    jest.advanceTimersByTime(600);
    expect(pending.length).toBe(2);

    // Second request resolves first
    pending[1].resolve({ options: ['रमेश', 'रामेश'] });
    await Promise.resolve();
    await Promise.resolve();
    expect(output.value).toBe('रमेश');

    // First (stale) request resolves later and MUST be ignored
    pending[0].resolve({ options: ['राम', 'रम'] });
    await Promise.resolve();
    await Promise.resolve();
    expect(output.value).toBe('रमेश');
    const chipTexts = chips.querySelectorAll('.chip').map((c) => c.textContent);
    expect(chipTexts).toEqual(['रामेश']);
  });
});

describe('Phase C1: mutate.js & overlay.js', () => {
  beforeEach(() => {
    installFakeDom();
    global.window.__moderation = { enabled: true, admin: false };
    global.window.__state = { tree: { id: 't1', title_en: 'Test' }, persons: [], relationships: [], lang: 'en' };
    global.window.refreshWithOverlay = jest.fn();
  });

  afterEach(() => {
    const { toast } = require('../public/js/overlay.js');
    clearTimeout(toast._t);
    delete global.api;
    delete global.overlay;
    delete global.mutate;
    delete global.refreshWithOverlay;
  });

  test('handles { status: "noop" } cleanly without corrupting overlay storage', async () => {
    const { createOverlay } = require('../public/js/overlay.js');
    const storeMap = new Map();
    const storage = {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => storeMap.set(k, String(v)),
      removeItem: (k) => storeMap.delete(k),
    };
    const overlay = createOverlay({ slug: 'suryapur', storage });
    const toastSpy = jest.spyOn(overlay, 'toast');
    global.window.overlay = overlay;
    global.api = {
      submitChange: jest.fn().mockResolvedValue({ status: 'noop' }),
    };

    loadClassicScript('public/js/mutate.js');

    const res = await window.mutate.updatePerson('p1', { name_en: 'Same' }, { changed: false, to: null });
    expect(res).toEqual({ pending: false, noop: true });
    expect(overlay.list()).toEqual([]);
    expect(toastSpy).toHaveBeenCalledWith('No changes to save');
  });

  test('overlay refuses malformed entries and survives throwing storage via try/catch', () => {
    const { createOverlay } = require('../public/js/overlay.js');
    const brokenStorage = {
      getItem: () => { throw new Error('QuotaExceeded'); },
      setItem: () => { throw new Error('SecurityError'); },
      removeItem: () => { throw new Error('SecurityError'); },
    };
    const overlay = createOverlay({ slug: 'suryapur', storage: brokenStorage });
    expect(() => overlay.add({ id: undefined, change: { entity: 'person' } })).not.toThrow();
    expect(overlay.list()).toEqual([]);

    overlay.add({ id: 'c1', change: { op_type: 'create', entity: 'person', payload: { name_en: 'Asha' } } });
    expect(overlay.list().length).toBe(1);
    const applied = overlay.applyOverlay({ tree: null, persons: [], relationships: [] });
    expect(applied.persons[0].__pending).toBe(true);
    expect(applied.persons[0].__pendingCreate).toBe(true);
  });

  test('blocks queued re-parenting and editing/deleting pending-create IDs cleanly', async () => {
    const { createOverlay } = require('../public/js/overlay.js');
    global.window.overlay = createOverlay({ slug: 'suryapur', storage: null });
    global.api = {
      submitChange: jest.fn().mockResolvedValue({ id: 'c1', status: 'pending' }),
    };
    loadClassicScript('public/js/mutate.js');

    await expect(
      window.mutate.updatePerson('p1', { name_en: 'Asha' }, { changed: true, to: 'p2' })
    ).rejects.toThrow(/re-parent|moderation|admin/i);

    await expect(
      window.mutate.updatePerson('pending-c1', { name_en: 'Asha' })
    ).rejects.toThrow(/approval|pending/i);

    await expect(
      window.mutate.deletePerson('pending-c1')
    ).rejects.toThrow(/approval|pending/i);
  });
});

describe('Phase C1: sidebar.js', () => {
  function buildSidebarDom() {
    const doc = installFakeDom();
    const sidebar = doc.createElement('aside');
    sidebar.id = 'sidebar';
    const title = doc.createElement('h2');
    title.id = 'sidebar-title';
    const btnClose = doc.createElement('button');
    btnClose.id = 'sidebar-close';
    const form = doc.createElement('form');
    form.id = 'person-form';

    const parentGroup = doc.createElement('div');
    parentGroup.id = 'parent-group';
    const parent = doc.createElement('select');
    parent.id = 'f-parent';
    parentGroup.appendChild(parent);

    const nameEn = doc.createElement('input');
    nameEn.id = 'f-name-en';
    const nameHi = doc.createElement('input');
    nameHi.id = 'f-name-hi';

    const livingGroup = doc.createElement('div');
    livingGroup.className = 'form-group admin-only year-tier';
    const living = doc.createElement('input');
    living.id = 'f-living';
    living.type = 'checkbox';
    living.checked = true;
    livingGroup.appendChild(living);

    const yearGroup = doc.createElement('div');
    yearGroup.className = 'form-group admin-only year-tier';
    const birth = doc.createElement('input');
    birth.id = 'f-birth';
    const deathField = doc.createElement('div');
    deathField.id = 'death-field';
    const death = doc.createElement('input');
    death.id = 'f-death';
    deathField.appendChild(death);
    yearGroup.append(birth, deathField);

    const notesGroup = doc.createElement('div');
    notesGroup.className = 'form-group admin-only';
    const notes = doc.createElement('textarea');
    notes.id = 'f-notes';
    notesGroup.appendChild(notes);

    const genderM = doc.createElement('input');
    genderM.type = 'radio';
    genderM.name = 'gender';
    genderM.value = 'M';
    genderM.checked = true;

    const married = doc.createElement('input');
    married.id = 'f-married';
    married.type = 'checkbox';
    const spouseFields = doc.createElement('div');
    spouseFields.id = 'spouse-fields';
    const spouseEn = doc.createElement('input');
    spouseEn.id = 'f-spouse-en';
    const spouseHi = doc.createElement('input');
    spouseHi.id = 'f-spouse-hi';
    const spouseLivingGroup = doc.createElement('div');
    spouseLivingGroup.className = 'form-group admin-only year-tier';
    const spouseLiving = doc.createElement('input');
    spouseLiving.id = 'f-spouse-living';
    spouseLiving.type = 'checkbox';
    spouseLiving.checked = true;
    spouseLivingGroup.appendChild(spouseLiving);
    const spouseYearGroup = doc.createElement('div');
    spouseYearGroup.className = 'form-group admin-only year-tier';
    const spouseBirth = doc.createElement('input');
    spouseBirth.id = 'f-spouse-birth';
    const spouseDeathField = doc.createElement('div');
    spouseDeathField.id = 'spouse-death-field';
    const spouseDeath = doc.createElement('input');
    spouseDeath.id = 'f-spouse-death';
    spouseDeathField.appendChild(spouseDeath);
    spouseYearGroup.append(spouseBirth, spouseDeathField);
    spouseFields.append(spouseEn, spouseHi, spouseLivingGroup, spouseYearGroup);

    const error = doc.createElement('div');
    error.id = 'form-error';
    const btnSave = doc.createElement('button');
    btnSave.id = 'btn-save';
    const btnDelete = doc.createElement('button');
    btnDelete.id = 'btn-delete';

    form.append(parentGroup, nameEn, nameHi, livingGroup, yearGroup, notesGroup, genderM, married, spouseFields, error, btnSave, btnDelete);
    sidebar.append(title, btnClose, form);
    doc.body.appendChild(sidebar);
    return { doc, sidebar, btnDelete, parent, birth, death, living, error };
  }

  afterEach(() => {
    const { toast } = require('../public/js/overlay.js');
    clearTimeout(toast._t);
    delete global.confirm;
    delete global.mutate;
    delete global.overlay;
  });

  test('re-enables #btn-delete after failure, uses moderation delete copy, and closes on Escape', async () => {
    const { doc, sidebar, btnDelete } = buildSidebarDom();
    const { resetStore, setState } = require('../public/js/store.js');
    const { initSidebar, openEdit } = require('../public/js/sidebar.js');

    resetStore();
    setState({
      locked: false,
      isMock: true,
      moderation: Object.freeze({ enabled: true, admin: false, showYearsDeceased: false, showBirthYearLiving: true }),
      persons: [{ id: 'p1', name_en: 'Mahendra', gender: 'M', deceased: false }],
      relationships: [],
    });

    const confirmSpy = jest.fn().mockReturnValue(true);
    global.confirm = confirmSpy;
    global.window.mutate = {
      deletePerson: jest.fn().mockRejectedValue(new Error('Network down')),
    };

    initSidebar({ client: { isMock: true } });
    openEdit('p1');
    expect(sidebar.classList.contains('open')).toBe(true);

    // Trigger delete failure -> button must re-enable in finally
    btnDelete.dispatchEvent({ type: 'click' });
    await Promise.resolve();
    await Promise.resolve();
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringMatching(/approval|moderation|request/i));
    expect(btnDelete.disabled).toBe(false);

    // Escape closes sidebar
    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    expect(sidebar.classList.contains('open')).toBe(false);
  });

  test('blocks editing pending-create cards, locks re-parenting when queued, and wires show_birth_year_living safely', () => {
    const { sidebar, parent, birth, living } = buildSidebarDom();
    const { resetStore, setState } = require('../public/js/store.js');
    const { openEdit } = require('../public/js/sidebar.js');

    const toastSpy = jest.fn();
    global.window.overlay = { toast: toastSpy };

    resetStore();
    setState({
      locked: false,
      isMock: true,
      moderation: Object.freeze({ enabled: true, admin: false, showYearsDeceased: false, showBirthYearLiving: true }),
      persons: [
        { id: 'pending-123', name_en: 'New Person', __pending: true, __pendingCreate: true },
        { id: 'p1', name_en: 'Mahendra', gender: 'M', deceased: false, birth_year: 1975 },
      ],
      relationships: [],
    });

    openEdit('pending-123');
    expect(sidebar.classList.contains('open')).toBe(false);
    expect(toastSpy).toHaveBeenCalledWith(expect.stringMatching(/approval|pending/i));

    openEdit('p1');
    expect(sidebar.classList.contains('open')).toBe(true);
    expect(parent.disabled).toBe(true);
    expect(birth.disabled).toBe(false);
    expect(living.disabled).toBe(true);
  });
});

describe('Phase C1: XSS escaping, pending badge, dead code, and export review', () => {
  beforeEach(() => {
    installFakeDom();
  });

  afterEach(() => {
    delete global.historyPanel;
    delete global.renderTree;
    delete global.doExport;
    delete global.ReviewSections;
    delete global.canvg;
    delete global.jspdf;
    delete global.api;
  });

  test('history.js renders entries with zero innerHTML and safely escapes XSS payloads via textContent', async () => {
    const payload = '<img src=x onerror=alert(1)>';
    global.api = {
      appliedChanges: jest.fn().mockResolvedValue([
        {
          id: 'c1',
          op_type: 'update',
          entity: 'person',
          status: 'applied',
          resolved_at: '2026-01-01T00:00:00.000Z',
          summary: {
            type: 'update',
            identity: { name_en: payload },
            changed: { name_en: { from: 'Old', to: payload } },
          },
        },
      ]),
    };

    loadClassicScript('public/js/history.js');
    await window.historyPanel.open();

    const panel = document.getElementById('history-panel');
    const list = panel.querySelector('#h-list');
    expect(panel.innerHtmlWrites).toBe(0);
    expect(list.innerHtmlWrites).toBe(0);
    expect(panel.querySelectorAll('img').length).toBe(0);
    expect(list.textContent).toContain(payload);
  });

  test('tree-render.js badges __pending cards, removes duplicate formatYears, and escapes selector IDs', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'tree-svg';
    const hint = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    hint.id = 'empty-hint';
    svg.appendChild(hint);
    document.body.appendChild(svg);

    loadClassicScript('public/js/node-metrics.js');
    loadClassicScript('public/js/tree-layout.js');
    loadClassicScript('public/js/tree-render.js');

    const treeRenderSrc = fs.readFileSync(path.join(__dirname, '..', 'public/js/tree-render.js'), 'utf8');
    expect(treeRenderSrc).not.toMatch(/function formatYears\s*\(/);

    const trickyId = 'id-"][onclick="x';
    window.__locked = true;
    window.renderTree({
      lang: 'en',
      tree: { title_en: 'Suryapur' },
      persons: [
        { id: 'root-1', name_en: 'Root' },
        { id: trickyId, name_en: 'Pending Child', __pending: true },
        { id: 'sib-2', name_en: 'Sibling' },
      ],
      relationships: [
        { parent_id: 'root-1', child_id: trickyId },
        { parent_id: 'root-1', child_id: 'sib-2' },
      ],
    });

    expect(svg.querySelectorAll('.node--pending').length).toBe(1);
    expect(svg.querySelectorAll('.pending-badge').length).toBe(1);

    const pendingNode = svg.querySelector('.node--pending');
    expect(() => pendingNode.dispatchEvent({ type: 'mouseenter' })).not.toThrow();
    expect(svg.querySelectorAll('.node.chain').length).toBe(2);
  });

  test('export.js skips redundant tree re-render on review export even when opts.lang differs from state.lang', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'tree-svg';
    svg.setAttribute('width', '400');
    svg.setAttribute('height', '300');
    svg.cloneNode = () => svg;
    document.body.appendChild(svg);

    global.XMLSerializer = class { serializeToString() { return '<svg/>'; } };
    const origCreateEl = document.createElement.bind(document);
    document.createElement = (tag) => {
      const el = origCreateEl(tag);
      if (tag === 'canvas') {
        el.getContext = () => ({ setTransform() {}, fillRect() {}, translate() {}, rotate() {}, drawImage() {} });
        el.toDataURL = () => 'data:image/png;base64,AAA';
      }
      return el;
    };
    global.window.canvg = {
      Canvg: { fromString: jest.fn().mockResolvedValue({ resize() {}, render: jest.fn().mockResolvedValue() }) },
    };
    const saveSpy = jest.fn();
    global.window.jspdf = {
      jsPDF: jest.fn().mockImplementation(() => ({ addImage() {}, save: saveSpy })),
    };
    global.window.ReviewSections = {
      appendFlattenedCards: jest.fn().mockResolvedValue(),
    };
    global.window.renderTree = jest.fn();
    global.window.__state = { lang: 'hi', tree: { title_en: 'Suryapur' }, persons: [], relationships: [] };

    loadClassicScript('public/js/export.js');
    await window.doExport({ format: 'review', lang: 'en' });

    expect(global.window.renderTree).not.toHaveBeenCalled();
    expect(saveSpy).toHaveBeenCalledWith('vanshavali-review.pdf');
  });

  test('main.js editTitle uses a clean dialog instead of window.prompt', async () => {
    const doc = installFakeDom();
    const promptSpy = jest.fn();
    global.window.prompt = promptSpy;

    const { resetStore, setState } = require('../public/js/store.js');
    const { editTitle } = require('../public/js/main.js');

    resetStore();
    setState({
      locked: false,
      lang: 'en',
      tree: { id: 't1', title_en: 'Suryapur Vanshavali', title_hi: 'सूर्यपुर वंशावली' },
    });

    const updateTitleSpy = jest.fn().mockResolvedValue({
      tree: { id: 't1', title_en: 'Updated Suryapur', title_hi: 'सूर्यपुर वंशावली' },
    });
    global.window.mutate = { updateTitle: updateTitleSpy };

    editTitle();
    expect(promptSpy).not.toHaveBeenCalled();

    const dlg = doc.getElementById('title-edit-dialog');
    expect(dlg).not.toBeNull();
    expect(dlg.open).toBe(true);

    const input = dlg.querySelector('input');
    input.value = 'Updated Suryapur';
    dlg.querySelector('form').dispatchEvent({ type: 'submit' });
    await Promise.resolve();
    await Promise.resolve();

    expect(updateTitleSpy).toHaveBeenCalledWith('title_en', 'Updated Suryapur');
    expect(dlg.open).toBe(false);
  });

  test('dead #tree-title and .deceased-toggle CSS rules are removed and context-menu uses moderation delete copy', () => {
    const mainCss = fs.readFileSync(path.join(__dirname, '..', 'public/css/main.css'), 'utf8');
    const sidebarCss = fs.readFileSync(path.join(__dirname, '..', 'public/css/sidebar.css'), 'utf8');
    expect(mainCss).not.toMatch(/#tree-title/);
    expect(sidebarCss).not.toMatch(/\.deceased-toggle/);

    const doc = installFakeDom();
    const menu = doc.createElement('div');
    menu.id = 'ctx-menu';
    const btnDel = doc.createElement('button');
    btnDel.id = 'ctx-delete';
    menu.appendChild(btnDel);
    doc.body.appendChild(menu);

    const confirmSpy = jest.fn().mockReturnValue(false);
    global.confirm = confirmSpy;
    global.window.__moderation = { enabled: true, admin: false };
    loadClassicScript('public/js/context-menu.js');
    doc.dispatchEvent({ type: 'DOMContentLoaded' });
    window.showCtxMenu({ clientX: 10, clientY: 10 }, 'p1');
    btnDel.dispatchEvent({ type: 'click' });
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringMatching(/approval|request/i));
    delete global.confirm;
    delete global.showCtxMenu;
    delete global.hideCtxMenu;
  });
});

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

describe('Phase E1: overlay.js optimistic edits', () => {
  const BASE = {
    tree: { id: 't1', title_en: 'Old Title' },
    persons: [{ id: 'a', name_en: 'A' }, { id: 'b', name_en: 'B' }, { id: 'c', name_en: 'C' }],
    relationships: [{ id: 'r1', parent_id: 'a', child_id: 'b' }, { id: 'r2', parent_id: 'b', child_id: 'c' }],
  };
  const change = (op_type, entity, target_id, payload) => ({ op_type, entity, target_id, payload });

  function overlayWith(...changes) {
    const { createOverlay } = require('../public/js/overlay.js');
    const overlay = createOverlay({ slug: 'suryapur', storage: createMemoryStorage() });
    changes.forEach((c, i) => overlay.add({ id: `c${i + 1}`, change: c }));
    return overlay;
  }

  beforeEach(() => { installFakeDom(); });
  afterEach(() => { clearTimeout(require('../public/js/overlay.js').toast._t); });

  test('applies edits, re-parenting, additions, deletions and titles in order without changing the base', () => {
    const before = JSON.stringify(BASE);
    const merged = overlayWith(
      change('update', 'person', 'c', { name_en: 'C2', parent_id: 'a' }),
      change('create', 'person', null, { name_en: 'New', parent_id: 'a' }),
      change('delete', 'person', 'b'),
      change('update', 'tree', null, { title_en: 'New Title' })
    ).applyOverlay(BASE);

    expect(merged.tree.title_en).toBe('New Title');
    expect(merged.persons).toEqual([
      { id: 'a', name_en: 'A' },
      { id: 'c', name_en: 'C2', __pending: true },
      { id: 'pending-c2', name_en: 'New', gender: 'M', __pending: true, __pendingCreate: true },
    ]);
    expect(merged.relationships.map((r) => [r.parent_id, r.child_id])).toEqual([['a', 'c'], ['a', 'pending-c2']]);
    expect(JSON.stringify(BASE)).toBe(before);
  });

  test('moving a person to the root removes their parent link', () => {
    const merged = overlayWith(change('update', 'person', 'c', { parent_id: null })).applyOverlay(BASE);
    expect(merged.relationships.map((r) => r.id)).toEqual(['r1']);
  });

  test('reconcile drops resolved edits, keeps pending ones, and announces rejections', async () => {
    const edit = change('update', 'person', 'a', { name_en: 'A2' });
    const overlay = overlayWith(edit, edit, edit, edit);
    const myChanges = jest.fn().mockResolvedValue({
      items: [
        { id: 'c1', status: 'applied' }, { id: 'c2', status: 'pending' },
        { id: 'c3', status: 'rejected' }, { id: 'c4', status: 'reverted' },
      ],
    });
    expect(await overlay.reconcile({ myChanges })).toBe(true);
    expect(myChanges).toHaveBeenCalledWith(overlay.token());
    expect(overlay.list().map((e) => e.id)).toEqual(['c2']);
    expect(document.getElementById('toast').textContent).toMatch(/not approved/i);
  });

  test('a failed reconcile keeps every pending edit', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const overlay = overlayWith(change('delete', 'person', 'a'));
    expect(await overlay.reconcile({ myChanges: async () => { throw new Error('offline'); } })).toBe(false);
    expect(overlay.list()).toHaveLength(1);
    warn.mockRestore();
  });

  test('corrupt stored data is ignored rather than breaking the tree', () => {
    const { createOverlay } = require('../public/js/overlay.js');
    for (const stored of ['not json', '{"id":1}', '[null,{"id":"x"},{"change":{}}]']) {
      const overlay = createOverlay({
        slug: 'suryapur', storage: createMemoryStorage({ 'vanshavali:suryapur:overlay': stored }),
      });
      expect(overlay.applyOverlay(BASE)).toEqual(BASE);
    }
  });
});

describe('Phase E1: mutate.js direct and queued paths', () => {
  const STATE = {
    tree: { id: 't1' },
    persons: [{ id: 'a', name_en: 'A' }, { id: 'b', name_en: 'B' }],
    relationships: [{ id: 'r1', parent_id: 'a', child_id: 'b' }],
  };

  function setup(moderation, api) {
    installFakeDom();
    window.__state = STATE;
    window.__moderation = moderation;
    window.overlay = { token: () => 'token-1', add: jest.fn(), toast: jest.fn() };
    window.refreshWithOverlay = jest.fn();
    global.api = api;
    loadClassicScript('public/js/mutate.js');
    return window.mutate;
  }

  afterEach(() => {
    for (const key of ['api', 'overlay', 'mutate', 'refreshWithOverlay']) delete global[key];
  });

  test.each([
    ['moderation is off', { enabled: false, admin: false }],
    ['the caller is an admin', { enabled: true, admin: true }],
  ])('writes directly and returns the next state when %s', async (_label, moderation) => {
    const api = {
      submitChange: jest.fn(),
      createPerson: jest.fn(async (d) => ({ id: 'n', name_en: d.name_en })),
      updatePerson: jest.fn(async (id, d) => ({ id, ...d })),
      deletePerson: jest.fn(async () => ({})),
      createRelationship: jest.fn(async (parent_id, child_id) => ({ id: `${parent_id}-${child_id}`, parent_id, child_id })),
      deleteRelationship: jest.fn(async () => ({})),
      patchTree: jest.fn(async (d) => ({ tree: { id: 't1', ...d } })),
    };
    const mutate = setup(moderation, api);

    const created = await mutate.createPersonWithParent({ name_en: 'New' }, 'a');
    expect(created.persons.map((p) => p.id)).toEqual(['a', 'b', 'n']);
    expect(created.relationships.map((r) => r.id)).toEqual(['r1', 'a-n']);

    const detached = await mutate.updatePerson('b', { name_en: 'B2' }, { changed: true, to: null });
    expect(detached.persons[1]).toEqual({ id: 'b', name_en: 'B2' });
    expect(detached.relationships).toEqual([]);
    expect(api.deleteRelationship).toHaveBeenCalledWith('r1');

    const deleted = await mutate.deletePerson('a');
    expect(deleted.persons.map((p) => p.id)).toEqual(['b']);
    expect(deleted.relationships).toEqual([]);

    expect(await mutate.updateTitle('title_en', 'T')).toEqual({ tree: { id: 't1', title_en: 'T' } });
    expect(api.submitChange).not.toHaveBeenCalled();
    expect(STATE.persons).toHaveLength(2);
  });

  test('queues every kind of edit for a moderated visitor and never writes directly', async () => {
    const submitChange = jest.fn(async () => ({ id: 'c1', status: 'pending' }));
    const mutate = setup({ enabled: true, admin: false }, { submitChange });
    const results = [
      await mutate.createPersonWithParent({ name_en: 'New' }, 'a'),
      await mutate.updatePerson('b', { name_en: 'B2' }),
      await mutate.deletePerson('b'),
      await mutate.updateTitle('title_hi', 'शीर्षक'),
    ];
    expect(results.every((r) => r.pending && r.id === 'c1')).toBe(true);
    expect(submitChange.mock.calls.map(([c]) => c)).toEqual([
      { op_type: 'create', entity: 'person', payload: { name_en: 'New', parent_id: 'a' }, client_token: 'token-1' },
      { op_type: 'update', entity: 'person', target_id: 'b', payload: { name_en: 'B2' }, client_token: 'token-1' },
      { op_type: 'delete', entity: 'person', target_id: 'b', client_token: 'token-1' },
      { op_type: 'update', entity: 'tree', target_id: 't1', payload: { title_hi: 'शीर्षक' }, client_token: 'token-1' },
    ]);
    expect(window.overlay.add).toHaveBeenCalledTimes(4);
    expect(window.refreshWithOverlay).toHaveBeenCalledTimes(4);
  });

  test('a failed submission leaves no optimistic edit behind', async () => {
    const mutate = setup({ enabled: true, admin: false }, {
      submitChange: jest.fn().mockRejectedValue(new Error('offline')),
    });
    await expect(mutate.deletePerson('b')).rejects.toThrow('offline');
    expect(window.overlay.add).not.toHaveBeenCalled();
  });
});

describe('Phase E1: sidebar.js collectForm', () => {
  const field = (value, disabled = false) => ({ value, disabled });
  const form = (overrides = {}) => ({
    form: { querySelector: (s) => (s.startsWith('[name="gender"]') ? { value: 'F' } : { value: 'M' }) },
    nameEn: field('  Asha  '), nameHi: field(' '),
    living: { checked: false, disabled: false }, birth: field('1920'), death: field('1990'),
    married: { checked: true }, spouseEn: field('Vikram'), spouseHi: field(''),
    spouseLiving: { checked: true, disabled: false }, spouseBirth: field('1925'), spouseDeath: field('1999'),
    seq: field('2'), notes: field(' note '),
    ...overrides,
  });

  test('trims text, parses numbers, and drops a death year for a living spouse', () => {
    const { collectForm } = require('../public/js/sidebar.js');
    expect(collectForm(form())).toEqual({
      name_en: 'Asha', name_hi: null, gender: 'F', deceased: true, birth_year: 1920, death_year: 1990,
      spouse_en: 'Vikram', spouse_hi: null, spouse_gender: 'M', spouse_deceased: false,
      spouse_birth_year: 1925, spouse_death_year: null, sequence: 2, notes: 'note',
    });
  });

  test('omits every restricted field that is disabled for a visitor', () => {
    const { collectForm } = require('../public/js/sidebar.js');
    const off = field('1', true);
    const data = collectForm(form({
      living: { checked: true, disabled: true }, spouseLiving: { checked: true, disabled: true },
      birth: off, death: off, spouseBirth: off, spouseDeath: off, seq: off, notes: off,
    }));
    expect(Object.keys(data).sort()).toEqual(['gender', 'name_en', 'name_hi', 'spouse_en', 'spouse_gender', 'spouse_hi']);
  });

  test('clears spouse names when unmarried', () => {
    const { collectForm } = require('../public/js/sidebar.js');
    const data = collectForm(form({ married: { checked: false } }));
    expect(data).toMatchObject({ spouse_en: null, spouse_hi: null, spouse_gender: null });
    expect(data).not.toHaveProperty('spouse_birth_year');
  });
});

describe('Phase E1: transliterate.js edge cases', () => {
  let input;
  let output;
  let chips;

  beforeEach(() => {
    jest.useFakeTimers();
    installFakeDom();
    [input, chips, output] = ['input', 'div', 'input'].map((tag) => document.createElement(tag));
    document.body.append(input, chips, output);
  });
  afterEach(() => { jest.useRealTimers(); });

  const type = async (value) => {
    input.value = value;
    input.dispatchEvent({ type: 'input', isComposing: false });
    await jest.advanceTimersByTimeAsync(600);
  };
  const attach = (translit) => {
    require('../public/js/transliterate.js').attachTransliterate(input, output, { isMock: false, translit });
  };

  test('debounces fast typing into one request and reuses a cached answer', async () => {
    const translit = jest.fn().mockResolvedValue({ options: ['सूरज'] });
    attach(translit);
    for (const partial of ['S', 'Su', 'Sur']) {
      input.value = partial;
      input.dispatchEvent({ type: 'input', isComposing: false });
      jest.advanceTimersByTime(100);
    }
    await type('Suraj');
    await type('');
    await type('Suraj');
    expect(translit.mock.calls).toEqual([['Suraj']]);
  });

  test('never overwrites Hindi the user already typed', async () => {
    output.value = 'मेरा नाम';
    attach(jest.fn().mockResolvedValue({ options: ['गीता', 'गीत'] }));
    await type('Geeta');
    expect(output.value).toBe('मेरा नाम');
    expect(chips.querySelectorAll('.chip').map((c) => c.textContent)).toEqual(['गीता', 'गीत']);
    chips.querySelectorAll('.chip')[1].dispatchEvent({ type: 'click' });
    expect(output.value).toBe('गीत');
  });

  test('an answer that arrives after the field is cleared is discarded', async () => {
    let resolve;
    attach(() => new Promise((r) => { resolve = r; }));
    await type('Mohan');
    await type('');
    resolve({ options: ['मोहन'] });
    await jest.advanceTimersByTimeAsync(0);
    expect(output.value).toBe('');
    expect(chips.children).toHaveLength(0);
  });

  test('shows a hint when the service fails or has nothing to offer, and does not cache either', async () => {
    const translit = jest.fn().mockRejectedValueOnce(new Error('503')).mockResolvedValue({ options: [] });
    attach(translit);
    await type('Zubin');
    expect(chips.textContent).toMatch(/unavailable/i);
    await type('');
    await type('Zubin');
    expect(chips.textContent).toMatch(/no suggestions/i);
    expect(translit).toHaveBeenCalledTimes(2);
    expect(output.value).toBe('');
  });
});

describe('Phase E1: node-metrics.js', () => {
  let metrics;
  beforeEach(() => {
    installFakeDom(); // no canvas context, so widths use the fixed per-character estimate
    jest.isolateModules(() => { metrics = require('../public/js/node-metrics.js'); });
  });

  test('formats whichever years are known', () => {
    const { formatYears } = metrics;
    expect([formatYears(1900, 1980), formatYears(1900), formatYears(null, 1980), formatYears()])
      .toEqual(['1900 – 1980', 'b. 1900', 'd. 1980', '']);
  });

  test('wraps long names without losing words and caps the number of lines', () => {
    const name = 'Raghunandan Prasad Verma Chandrashekhar Mishra Suryavanshi';
    const { nameLines, width } = metrics.boxSpec(name);
    expect(nameLines).toHaveLength(metrics.M.MAX_NAME_LINES);
    expect(nameLines.join(' ')).toBe(name);
    expect(width).toBe(metrics.M.MAX_W);
    expect(metrics.boxSpec('').nameLines).toEqual(['']);
  });

  test('a couple is as wide as both boxes plus the gap, with the spouse gender inferred', () => {
    const couple = metrics.cardSpec({ name_en: 'Asha', gender: 'F', spouse_en: 'Vikram' }, 'en');
    expect(couple.isCouple).toBe(true);
    expect(couple.width).toBe(couple.person.box.width + metrics.M.COUPLE_GAP + couple.spouse.box.width);
    expect(couple.spouse).toMatchObject({ gender: 'M', offsetX: couple.person.box.width + metrics.M.COUPLE_GAP });
    expect(metrics.cardSpec({ name_en: 'Asha' }, 'en').isCouple).toBe(false);
  });

  test('uses Hindi names in HI mode with an English fallback', () => {
    const { nameFor, spouseNameFor } = metrics;
    const p = { name_en: 'Asha', name_hi: 'आशा', spouse_en: 'Vikram' };
    expect([nameFor(p, 'hi'), nameFor(p, 'en'), nameFor({ name_en: 'Asha' }, 'hi')]).toEqual(['आशा', 'Asha', 'Asha']);
    expect(spouseNameFor(p, 'hi')).toBe('Vikram');
  });

  test('widthMap lets only the focal person grow past the standard width', () => {
    const person = (id) => ({ id, name_en: 'Raghunandan Verma' });
    const widths = metrics.widthMap([person('focal'), person('other')], 'en', 'focal');
    expect(widths.other).toBe(metrics.M.MAX_W);
    expect(widths.focal).toBeGreaterThan(widths.other);
    expect(widths.focal).toBeLessThanOrEqual(metrics.M.MAX_W_EMPH);
  });
});

describe('Phase E1: LocalMockClient', () => {
  const SEED = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'demo', 'seed.json'), 'utf8'));
  const idOf = (name) => SEED.persons.find((p) => p.name_en === name).id;
  const LIVING = 'Rajendra Verma';

  function createClients(sessionStorage = createMemoryStorage()) {
    const { LocalMockClient } = require('../public/js/clients/local-mock-client.js');
    const shared = {
      sessionStorage, storage: createMemoryStorage(), seedData: SEED,
      fetchImpl: () => { throw new Error('demo mode must not use the network'); },
    };
    return {
      visitor: new LocalMockClient({ ...shared, mode: 'tree' }),
      admin: new LocalMockClient({ ...shared, mode: 'admin' }),
    };
  }

  test('rejects cycles and unknown people', async () => {
    const { admin } = createClients();
    const { relationships } = await admin.getTree();
    const { parent_id: parent, child_id: child } = relationships[0];
    await expect(admin.createRelationship(child, parent)).rejects.toMatchObject({ status: 400 });
    await expect(admin.createRelationship(parent, parent)).rejects.toMatchObject({ status: 400 });
    await expect(admin.updatePerson('missing', { name_en: 'X' })).rejects.toMatchObject({ status: 404 });
    expect((await admin.getTree()).relationships).toEqual(relationships);
  });

  test('a visitor never sees notes or living years, while the demo admin does', async () => {
    const { visitor, admin } = createClients();
    await admin.updatePerson(idOf(LIVING), { notes: 'private', birth_year: 1971 });
    const find = async (client) => (await client.getTree()).persons.find((p) => p.id === idOf(LIVING));
    expect(await find(admin)).toMatchObject({ notes: 'private', birth_year: 1971 });
    const seen = await find(visitor);
    expect(seen.birth_year).toBeNull();
    expect(seen).not.toHaveProperty('notes');
    expect(JSON.stringify(await visitor.appliedChanges())).not.toMatch(/private|:1971[,}]/);
  });

  test('reverting a deletion restores the person and their links; a second revert is refused', async () => {
    const { admin } = createClients();
    const byId = (a, b) => a.id.localeCompare(b.id);
    const before = await admin.getTree();
    await admin.deletePerson(idOf(LIVING));
    expect((await admin.getTree()).relationships.length).toBeLessThan(before.relationships.length);

    const [deletion] = await admin.listChanges('applied');
    await admin.revert(deletion.id);
    const after = await admin.getTree();
    expect(after.persons.sort(byId)).toEqual(before.persons.sort(byId));
    expect(after.relationships.sort(byId)).toEqual(before.relationships.sort(byId));
    await expect(admin.revert(deletion.id)).rejects.toMatchObject({ status: 409 });
  });

  test('saves a shorter lineage and keeps the focal person\'s descendants', async () => {
    const { admin } = createClients();
    const { ancestors, focal } = await admin.getLineage();
    expect(ancestors).toHaveLength(3);
    const saved = await admin.setLineage([ancestors[0], { name_en: 'New Elder' }]);
    expect(saved.ancestors.map((a) => a.name_en)).toEqual([ancestors[0].name_en, 'New Elder']);
    expect(saved.focal.id).toBe(focal.id);
    expect((await admin.getTree()).persons).toHaveLength(SEED.persons.length - 1);
  });

  test('corrupt session data falls back to a fresh copy of the seed', async () => {
    const { visitor } = createClients(createMemoryStorage({ 'vanshavali:mock:state': '{broken' }));
    expect((await visitor.getTree()).persons).toHaveLength(SEED.persons.length);
  });
});
