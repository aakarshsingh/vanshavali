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
    hidden: false,
    disabled: false,
    open: false,
    scrollLeft: 0,
    scrollTop: 0,
    scrollWidth: 1600,
    scrollHeight: 1200,
    clientWidth: 390,
    clientHeight: 780,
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
    get firstChild() { return this.children[0] || null; },
    setAttribute(k, v) {
      const val = String(v);
      this.attributes[k] = val;
      if (k === 'id') this.id = val;
      if (k === 'class') this.className = val;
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
    cloneNode(deep) {
      const clone = createFakeElement(this.tagName, ownerDoc);
      clone.id = this.id;
      clone.className = this.className;
      clone.attributes = { ...this.attributes };
      if (deep) {
        for (const c of this.children) clone.appendChild(c.cloneNode(true));
      }
      return clone;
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
    setPointerCapture() {},
    releasePointerCapture() {},
    focus() { ownerDoc.activeElement = this; },
    blur() {},
    scrollTo({ left = 0, top = 0 } = {}) { this.scrollLeft = left; this.scrollTop = top; },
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
      return { left: 10, right: 10 + this.offsetWidth, top: 10, bottom: 10 + this.offsetHeight, width: this.offsetWidth, height: this.offsetHeight };
    },
  };
  el.classList = makeClassList(el);
  return el;
}

function installFakeDom({ innerWidth = 390, innerHeight = 844 } = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const doc = {
    readyState: 'loading',
    activeElement: null,
    documentElement: { clientWidth: innerWidth, clientHeight: innerHeight },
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
  global.window.innerWidth = innerWidth;
  global.window.innerHeight = innerHeight;
  global.window.location = { pathname: '/mock' };
  global.window.matchMedia = () => ({ matches: innerWidth < 768 });
  global.window.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, []);
    winListeners.get(type).push(fn);
  };
  global.window.dispatchEvent = (event) => {
    const evt = { preventDefault() {}, stopPropagation() {}, ...event };
    for (const fn of (winListeners.get(evt.type) || [])) fn(evt);
  };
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

describe('Phase C2: icons, HTML structure, and CSS ergonomics', () => {
  test('public/vendor/icons.js defines self-hosted more-vertical icon', () => {
    installFakeDom();
    loadClassicScript('public/vendor/icons.js');
    const svg = window.lucide.buildIconSvg('more-vertical');
    expect(svg).not.toBeNull();
    expect(svg.children.length).toBeGreaterThanOrEqual(3);
  });

  test('public/index.html wires mobile toolbar overflow menu, search clear, zoom controls, and bottom sheet', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
    expect(html).toContain('id="btn-more"');
    expect(html).toContain('id="more-menu"');
    expect(html).toContain('id="btn-search-toggle"');
    expect(html).toContain('id="btn-search-clear"');
    expect(html).toContain('class="zoom-controls"');
    expect(html).toContain('id="person-sheet"');
  });

  test('CSS enforces >=16px inputs, >=44px mobile touch targets, lineage dimming, and hides tiny SVG hover circles on touch', () => {
    const mainCss = fs.readFileSync(path.join(__dirname, '..', 'public/css/main.css'), 'utf8');
    const sidebarCss = fs.readFileSync(path.join(__dirname, '..', 'public/css/sidebar.css'), 'utf8');
    expect(mainCss).toMatch(/min-width:\s*44px/);
    expect(mainCss).toMatch(/min-height:\s*44px/);
    expect(mainCss).toMatch(/has-lineage-focus/);
    expect(mainCss).toMatch(/touch-action:\s*none/);
    expect(mainCss).toMatch(/@media\s*\(hover:\s*none\)[\s\S]*?\.node\s+\.affordance[\s\S]*?display:\s*none/);
    expect(sidebarCss).toMatch(/font-size:\s*(1rem|16px)/);
  });
});

describe('Phase C2: canvas Pointer Events, pinch-to-zoom, and mobile auto-fit', () => {
  afterEach(() => {
    delete global.initCanvas;
    delete global.__setScale;
    delete global.__reapplyScale;
    delete global.__fitInitialView;
    delete global.__canvasScale;
  });

  test('pans via Pointer Events and scales via two-finger pinch-to-zoom', () => {
    const doc = installFakeDom({ innerWidth: 390, innerHeight: 844 });
    const viewport = doc.createElement('div');
    viewport.id = 'tree-viewport';
    viewport.clientWidth = 390;
    viewport.clientHeight = 760;
    viewport.scrollLeft = 200;
    viewport.scrollTop = 150;
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'tree-svg';
    svg.setAttribute('width', '2000');
    svg.setAttribute('height', '1500');
    viewport.appendChild(svg);
    doc.body.appendChild(viewport);

    loadClassicScript('public/js/canvas.js');
    window.initCanvas();

    // Single pointer pan on SVG background
    svg.dispatchEvent({ type: 'pointerdown', pointerId: 1, pointerType: 'touch', clientX: 150, clientY: 200, target: svg });
    window.dispatchEvent({ type: 'pointermove', pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 160 });
    window.dispatchEvent({ type: 'pointerup', pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 160 });
    expect(viewport.scrollLeft).toBe(250);
    expect(viewport.scrollTop).toBe(190);

    // Two-finger pinch-out zooms in
    const beforeScale = window.__canvasScale;
    svg.dispatchEvent({ type: 'pointerdown', pointerId: 10, pointerType: 'touch', clientX: 100, clientY: 200, target: svg });
    svg.dispatchEvent({ type: 'pointerdown', pointerId: 11, pointerType: 'touch', clientX: 200, clientY: 200, target: svg });
    window.dispatchEvent({ type: 'pointermove', pointerId: 11, pointerType: 'touch', clientX: 280, clientY: 200 });
    window.dispatchEvent({ type: 'pointerup', pointerId: 10, pointerType: 'touch', clientX: 100, clientY: 200 });
    window.dispatchEvent({ type: 'pointerup', pointerId: 11, pointerType: 'touch', clientX: 280, clientY: 200 });
    expect(window.__canvasScale).toBeGreaterThan(beforeScale);
  });

  test('__fitInitialView auto-fits a wide focal couple unclipped inside 390px mobile viewport', () => {
    const doc = installFakeDom({ innerWidth: 390, innerHeight: 844 });
    const viewport = doc.createElement('div');
    viewport.id = 'tree-viewport';
    viewport.clientWidth = 390;
    viewport.clientHeight = 760;
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'tree-svg';
    svg.setAttribute('width', '2000');
    svg.setAttribute('height', '1500');

    const focal = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
    focal.setAttribute('class', 'node');
    focal.setAttribute('data-focal', 'true');
    const bg = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('class', 'couple-bg');
    bg.setAttribute('x', '790');
    bg.setAttribute('y', '120');
    bg.setAttribute('width', '420');
    bg.setAttribute('height', '96');
    focal.appendChild(bg);
    svg.appendChild(focal);
    viewport.appendChild(svg);
    doc.body.appendChild(viewport);

    loadClassicScript('public/js/canvas.js');
    window.initCanvas();

    expect(typeof window.__fitInitialView).toBe('function');
    window.__fitInitialView(focal);

    // 420px focal couple scaled into 390px viewport must fit with padding (rendered width <= 370px)
    const renderedW = 420 * window.__canvasScale;
    expect(renderedW).toBeLessThanOrEqual(370);
    expect(window.__canvasScale).toBeGreaterThanOrEqual(0.5);

    // Horizontally centered on focal couple center (790 + 210 = 1000)
    const expectedScrollLeft = 1000 * window.__canvasScale - 390 / 2;
    expect(Math.abs(viewport.scrollLeft - expectedScrollLeft)).toBeLessThan(2);
  });
});

describe('Phase C2: minimap mobile default OFF, aria-pressed, and Pointer Events', () => {
  afterEach(() => {
    delete global.updateMinimap;
    delete global.updateMinimapRect;
  });

  function setupMinimap(innerWidth) {
    const doc = installFakeDom({ innerWidth, innerHeight: 844 });
    const wrap = doc.createElement('div');
    wrap.id = 'minimap';
    const holder = doc.createElement('div');
    holder.id = 'minimap-holder';
    holder.clientWidth = 200;
    holder.clientHeight = 150;
    holder.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 150 });
    const rect = doc.createElement('div');
    rect.id = 'minimap-rect';
    wrap.append(holder, rect);

    const viewport = doc.createElement('div');
    viewport.id = 'tree-viewport';
    viewport.clientWidth = innerWidth;
    viewport.clientHeight = 760;
    viewport.scrollWidth = 2000;
    viewport.scrollHeight = 1500;
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'tree-svg';
    svg.setAttribute('width', '2000');
    svg.setAttribute('height', '1500');
    viewport.appendChild(svg);

    const toggle = doc.createElement('button');
    toggle.id = 'btn-minimap';

    doc.body.append(toggle, viewport, wrap);
    loadClassicScript('public/js/minimap.js');
    doc.dispatchEvent({ type: 'DOMContentLoaded' });
    return { wrap, holder, toggle, viewport };
  }

  test('defaults OFF on < 768px with aria-pressed="false" and toggles cleanly with Pointer Events and zero innerHTML', () => {
    const { wrap, holder, toggle, viewport } = setupMinimap(390);
    expect(wrap.hidden).toBe(true);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    toggle.dispatchEvent({ type: 'click' });
    expect(wrap.hidden).toBe(false);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(holder.innerHtmlWrites).toBe(0);

    holder.dispatchEvent({ type: 'pointerdown', pointerId: 1, clientX: 100, clientY: 75 });
    expect(viewport.scrollLeft).toBeGreaterThan(0);
    expect(viewport.scrollTop).toBeGreaterThan(0);
    window.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  });

  test('defaults ON on >= 768px with aria-pressed="true"', () => {
    const { wrap, toggle } = setupMinimap(1280);
    expect(wrap.hidden).toBe(false);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('Phase C2: bottom-sheet.js lineage highlight, dimming, and touch actions', () => {
  afterEach(() => {
    delete global.openEdit;
    delete global.openNew;
    delete global.openBottomSheet;
    delete global.closeBottomSheet;
  });

  test('opens legible details, highlights lineage to root, dims non-lineage nodes, and toggles edit actions by lock state', () => {
    const doc = installFakeDom({ innerWidth: 390, innerHeight: 844 });
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'tree-svg';
    const nodes = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
    nodes.setAttribute('class', 'nodes');
    for (const id of ['root', 'child1', 'child2']) {
      const g = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'node');
      g.setAttribute('data-id', id);
      nodes.appendChild(g);
    }
    svg.appendChild(nodes);

    const backdrop = doc.createElement('div');
    backdrop.id = 'bottom-sheet-backdrop';
    backdrop.hidden = true;
    const sheet = doc.createElement('section');
    sheet.id = 'person-sheet';
    sheet.hidden = true;
    doc.body.append(svg, backdrop, sheet);

    const { resetStore, setState } = require('../public/js/store.js');
    const { initBottomSheet, openBottomSheet, closeBottomSheet } = require('../public/js/bottom-sheet.js');

    resetStore();
    setState({
      locked: true,
      lang: 'en',
      persons: [
        { id: 'root', name_en: 'Mahendra Verma', name_hi: 'महेन्द्र वर्मा', spouse_en: 'Kamla Devi' },
        { id: 'child1', name_en: 'Rajendra Verma', name_hi: 'राजेन्द्र वर्मा', spouse_en: 'Sunita Verma', birth_year: 1965 },
        { id: 'child2', name_en: 'Devendra Verma' },
      ],
      relationships: [
        { parent_id: 'root', child_id: 'child1' },
        { parent_id: 'root', child_id: 'child2' },
      ],
    });

    const editSpy = jest.fn();
    const newSpy = jest.fn();
    global.window.openEdit = editSpy;
    global.window.openNew = newSpy;

    initBottomSheet();
    openBottomSheet('child1');

    expect(sheet.hidden).toBe(false);
    expect(sheet.innerHtmlWrites).toBe(0);
    expect(sheet.textContent).toContain('Rajendra Verma');
    expect(sheet.textContent).toContain('Sunita Verma');
    expect(sheet.textContent).toContain('Mahendra Verma');

    // Lineage highlighted + non-lineage dimming class set on SVG
    expect(svg.classList.contains('has-lineage-focus')).toBe(true);
    const chainIds = svg.querySelectorAll('.node.chain').map((n) => n.getAttribute('data-id'));
    expect(chainIds).toEqual(['root', 'child1']);

    // Locked mode hides edit/add/delete actions
    expect(sheet.querySelector('#sheet-btn-edit')).toBeNull();

    // Unlocked mode shows Edit / Add Child / Delete touch buttons
    setState({ locked: false });
    openBottomSheet('child1');
    const btnEdit = sheet.querySelector('#sheet-btn-edit');
    const btnAdd = sheet.querySelector('#sheet-btn-add-child');
    const btnDel = sheet.querySelector('#sheet-btn-delete');
    expect(btnEdit).not.toBeNull();
    expect(btnAdd).not.toBeNull();
    expect(btnDel).not.toBeNull();

    btnEdit.dispatchEvent({ type: 'click' });
    expect(editSpy).toHaveBeenCalledWith('child1');
    expect(sheet.hidden).toBe(true);
    expect(svg.classList.contains('has-lineage-focus')).toBe(false);
    expect(svg.querySelectorAll('.node.chain').length).toBe(0);

    // Re-open and close cleanly
    openBottomSheet('child1');
    closeBottomSheet();
    expect(sheet.hidden).toBe(true);
    expect(svg.classList.contains('has-lineage-focus')).toBe(false);
  });

  test('lists children in the same order as the tree, not the stored order', () => {
    const doc = installFakeDom({ innerWidth: 390, innerHeight: 844 });
    const backdrop = doc.createElement('div');
    backdrop.id = 'bottom-sheet-backdrop';
    const sheet = doc.createElement('section');
    sheet.id = 'person-sheet';
    doc.body.append(backdrop, sheet);
    global.window.compareSiblings = require('../public/js/tree-layout.js').compareSiblings;

    const { resetStore, setState } = require('../public/js/store.js');
    const { openBottomSheet } = require('../public/js/bottom-sheet.js');
    resetStore();
    setState({
      locked: true,
      lang: 'en',
      persons: [
        { id: 'root', name_en: 'Mahendra' },
        { id: 'undated', name_en: 'Undated' },
        { id: 'younger', name_en: 'Younger', birth_year: 1970 },
        { id: 'older', name_en: 'Older', birth_year: 1960 },
        { id: 'numbered', name_en: 'Numbered', birth_year: 1980, sequence: 1 },
      ],
      relationships: ['undated', 'younger', 'older', 'numbered']
        .map((id) => ({ parent_id: 'root', child_id: id })),
    });

    openBottomSheet('root');
    const text = sheet.textContent;
    const shown = ['Undated', 'Younger', 'Older', 'Numbered']
      .sort((a, b) => text.indexOf(a) - text.indexOf(b));
    expect(text).toContain('Children (4)');
    expect(shown).toEqual(['Numbered', 'Older', 'Younger', 'Undated']);
  });
});

describe('Phase C2: viewport clamping for context menu, Help popover, and Search navigation', () => {
  afterEach(() => {
    delete global.showCtxMenu;
    delete global.hideCtxMenu;
  });

  test('context-menu.js clamps #ctx-menu inside 390x844 viewport bounds', () => {
    const doc = installFakeDom({ innerWidth: 390, innerHeight: 844 });
    const menu = doc.createElement('div');
    menu.id = 'ctx-menu';
    menu.offsetWidth = 180;
    menu.offsetHeight = 140;
    doc.body.appendChild(menu);

    loadClassicScript('public/js/context-menu.js');
    window.showCtxMenu({ clientX: 375, clientY: 820 }, 'p1');

    expect(parseFloat(menu.style.left)).toBeLessThanOrEqual(390 - 180 - 8);
    expect(parseFloat(menu.style.left)).toBeGreaterThanOrEqual(8);
    expect(parseFloat(menu.style.top)).toBeLessThanOrEqual(844 - 140 - 8);
    expect(parseFloat(menu.style.top)).toBeGreaterThanOrEqual(8);
  });

  test('Search renders role="option" with branch/spouse disambiguation, Up/Down/Enter nav, clear button, and clamped Help popover', () => {
    const doc = installFakeDom({ innerWidth: 390, innerHeight: 844 });
    const toolbar = doc.createElement('header');
    toolbar.id = 'toolbar';
    const searchWrap = doc.createElement('div');
    searchWrap.id = 'search-wrap';
    const searchInput = doc.createElement('input');
    searchInput.id = 'search-input';
    const clearBtn = doc.createElement('button');
    clearBtn.id = 'btn-search-clear';
    clearBtn.hidden = true;
    const searchResults = doc.createElement('div');
    searchResults.id = 'search-results';
    searchResults.hidden = true;
    searchWrap.append(searchInput, clearBtn, searchResults);

    const helpBtn = doc.createElement('button');
    helpBtn.id = 'btn-help';
    helpBtn.getBoundingClientRect = () => ({ left: 320, right: 380, top: 8, bottom: 52, width: 60, height: 44 });
    const helpPop = doc.createElement('div');
    helpPop.id = 'help-popover';
    helpPop.offsetWidth = 320;
    helpPop.offsetHeight = 260;
    helpPop.hidden = true;

    toolbar.append(searchWrap, helpBtn);
    doc.body.append(toolbar, helpPop);

    const { resetStore, setState } = require('../public/js/store.js');
    const { wireSearch, wireHelp } = require('../public/js/main.js');

    resetStore();
    setState({
      persons: [
        { id: 'p0', name_en: 'Hariprasad Verma' },
        { id: 'p1', name_en: 'Amit Verma', spouse_en: 'Priya Verma' },
        { id: 'p2', name_en: 'Amit Verma', spouse_en: 'Neha Verma' },
      ],
      relationships: [
        { parent_id: 'p0', child_id: 'p1' },
      ],
    });

    const focusSpy = jest.fn();
    wireSearch({ onSelect: focusSpy });
    wireHelp();

    searchInput.value = 'Amit';
    searchInput.dispatchEvent({ type: 'input' });

    const options = searchResults.querySelectorAll('[role="option"]');
    expect(options.length).toBe(2);
    expect(clearBtn.hidden).toBe(false);
    expect(options[0].textContent).toContain('Priya Verma');
    expect(options[0].textContent).toContain('Hariprasad Verma');
    expect(options[1].textContent).toContain('Neha Verma');

    // Keyboard navigation: ArrowDown twice -> selects 2nd option -> Enter invokes onSelect('p2')
    searchInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    searchInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    expect(options[1].classList.contains('active')).toBe(true);
    expect(options[1].getAttribute('aria-selected')).toBe('true');

    searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    expect(focusSpy).toHaveBeenCalledWith('p2');
    expect(searchResults.hidden).toBe(true);

    // Clear button clears input and hides itself
    searchInput.value = 'Amit';
    searchInput.dispatchEvent({ type: 'input' });
    clearBtn.dispatchEvent({ type: 'click' });
    expect(searchInput.value).toBe('');
    expect(clearBtn.hidden).toBe(true);
    expect(searchResults.hidden).toBe(true);

    // Help popover clamps within 390x844
    helpBtn.dispatchEvent({ type: 'click' });
    expect(helpPop.hidden).toBe(false);
    expect(parseFloat(helpPop.style.left)).toBeLessThanOrEqual(390 - 320 - 8);
    expect(parseFloat(helpPop.style.left)).toBeGreaterThanOrEqual(8);
  });
});
