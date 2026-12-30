// Phase E1: hostile names, titles and captions must only ever be rendered as text.
//
// The DOM stub below throws on every HTML-parsing sink and on inline event
// handler attributes, so a renderer that builds markup from data fails here.

process.env.USE_MOCK_DB = '1';
process.env.SESSION_SECRET = 'phase-e1-xss-test-secret-at-least-32-bytes-long';

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const pool = require('../src/db/client');
const { runMigrations } = require('../src/db/migrate');
const app = require('../server');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PAYLOADS = [
  '<img src=x onerror=alert(1)>',
  '"><script>alert(1)</script>',
  "'-alert(1)-'",
  '</text><foreignObject><body onload=alert(1)>',
  'javascript:alert(1)',
];

class TrapElement {
  constructor(tag) {
    this.tagName = String(tag).toLowerCase();
    this.attributes = {};
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.className = '';
    this.value = '';
    this.hidden = false;
    this.parentNode = null;
    this.ownText = '';
    this.listeners = {};
    const names = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      add: (c) => { if (!names().includes(c)) this.className = [...names(), c].join(' '); },
      remove: (c) => { this.className = names().filter((n) => n !== c).join(' '); },
      contains: (c) => names().includes(c),
    };
  }

  set innerHTML(_v) { throw new Error('innerHTML must not be used'); }

  set outerHTML(_v) { throw new Error('outerHTML must not be used'); }

  insertAdjacentHTML() { throw new Error('insertAdjacentHTML must not be used'); }

  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); }

  set textContent(v) { this.ownText = v == null ? '' : String(v); this.children = []; }

  get firstChild() { return this.children[0] || null; }

  setAttribute(name, value) {
    if (/^on/i.test(name)) throw new Error(`inline handler ${name} must not be set`);
    if (name === 'class') this.className = String(value);
    if (name === 'id') this.id = String(value);
    this.attributes[name] = String(value);
  }

  getAttribute(name) { return this.attributes[name] ?? null; }

  removeAttribute(name) { delete this.attributes[name]; }

  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }

  append(...nodes) { nodes.forEach((n) => this.appendChild(n)); }

  removeChild(child) { this.children = this.children.filter((c) => c !== child); return child; }

  addEventListener(type, fn) { this.listeners[type] = fn; }

  focus() {}

  all() { return this.children.flatMap((c) => [c, ...c.all()]); }

  querySelectorAll(selector) {
    return this.all().filter((el) => selector.split(',').some((part) => {
      const last = part.trim().split(/\s+/).pop();
      const [, tag, id] = last.match(/^([a-z]*)(?:#([\w-]+))?/i);
      const classes = (last.match(/\.[\w-]+/g) || []).map((c) => c.slice(1));
      return (!tag || el.tagName === tag) && (!id || el.id === id) && classes.every((c) => el.classList.contains(c));
    }));
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function installDom(ids) {
  const body = new TrapElement('body');
  global.window = global;
  global.document = {
    readyState: 'loading',
    body,
    fonts: { ready: Promise.resolve() },
    createElement: (tag) => (tag === 'canvas' ? { getContext: () => null } : new TrapElement(tag)),
    createElementNS: (_ns, tag) => new TrapElement(tag),
    getElementById: (id) => body.all().find((el) => el.id === id) || null,
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    addEventListener() {},
  };
  return Object.fromEntries(Object.entries(ids).map(([id, tag]) => {
    const el = new TrapElement(tag);
    el.id = id;
    body.appendChild(el);
    return [id, el];
  }));
}

function loadClassicScripts(...files) {
  const code = files.map((f) => fs.readFileSync(path.join(PUBLIC_DIR, 'js', f), 'utf8')).join('\n');
  // eslint-disable-next-line no-eval
  (0, eval)(`(() => {${code}\n})()`);
}

// The payload is shown as text, and nothing it contains became an element,
// a link target, or an attribute other than inert data-* values.
function expectRenderedAsText(root, payload, allowedTags) {
  expect(root.textContent.replace(/\s+/g, '')).toContain(payload.replace(/\s+/g, ''));
  for (const el of root.all()) {
    expect(allowedTags).toContain(el.tagName);
    for (const [name, value] of Object.entries(el.attributes)) {
      if (!name.startsWith('data-')) expect(value).not.toContain(payload);
    }
  }
}

function listFiles(dir, extension) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full, extension);
    return entry.name.endsWith(extension) ? [full] : [];
  });
}

describe('Phase E1: hostile data renders as text', () => {
  const SVG_TAGS = ['g', 'rect', 'text', 'line', 'path', 'circle'];

  test.each(PAYLOADS)('tree SVG, ancestor strip, title and era caption: %s', (payload) => {
    const { 'tree-svg': svg } = installDom({ 'tree-svg': 'svg' });
    loadClassicScripts('node-metrics.js', 'tree-layout.js', 'tree-render.js');
    const person = (id) => ({ id, name_en: `${id} ${payload}`, name_hi: payload, spouse_en: payload, spouse_hi: payload });
    const persons = ['elder', 'focal', 'son', 'daughter'].map(person);
    const relationships = [['elder', 'focal'], ['focal', 'son'], ['focal', 'daughter']]
      .map(([parent_id, child_id]) => ({ parent_id, child_id }));
    const tree = {
      title_en: payload, title_hi: payload, ancestor_era_caption: payload,
      ancestor_strip_enabled: true, focal_person_id: 'focal',
    };
    for (const lang of ['en', 'hi']) {
      window.renderTree({ lang, tree, persons, relationships });
      expect(svg.querySelectorAll('.node')).toHaveLength(3);
      expect(svg.querySelector('.ancestor-era').textContent).toBe(payload);
      expectRenderedAsText(svg, payload, SVG_TAGS);
    }
  });

  test.each(PAYLOADS)('public version history: %s', async (payload) => {
    const { 'history-panel': panel } = installDom({ 'history-panel': 'aside' });
    const summaries = [
      { op_type: 'create', entity: 'person', summary: { type: 'create', after: { person: { name_en: payload } } } },
      { op_type: 'delete', entity: 'person', summary: { type: 'delete', before: { person: { name_en: payload } } } },
      { op_type: 'update', entity: 'person', summary: { type: 'update', identity: { name_en: payload }, changed: { name_en: { from: payload, to: 'x' } } } },
      { op_type: 'update', entity: 'tree', summary: { type: 'update', changed: { [payload]: { from: 'a', to: payload } } } },
    ];
    global.api = { appliedChanges: async () => summaries.map((s, i) => ({ id: String(i), status: 'applied', ...s })) };
    loadClassicScripts('history.js');
    await window.historyPanel.open();
    expect(panel.querySelectorAll('.h-item')).toHaveLength(4);
    expectRenderedAsText(panel, payload, ['div', 'span', 'h2', 'button']);
  });

  test.each(PAYLOADS)('person bottom sheet: %s', (payload) => {
    const { 'person-sheet': sheet } = installDom({ 'person-sheet': 'section' });
    const { setState, resetStore } = require('../public/js/store.js');
    const { openBottomSheet } = require('../public/js/bottom-sheet.js');
    resetStore();
    setState({
      locked: false,
      persons: ['a', 'b', 'c'].map((id) => ({ id, name_en: payload, name_hi: `${payload} hi`, spouse_en: payload })),
      relationships: [{ parent_id: 'a', child_id: 'b' }, { parent_id: 'b', child_id: 'c' }],
    });
    openBottomSheet('b');
    expect(sheet.querySelectorAll('.sheet-pill')).toHaveLength(2);
    expectRenderedAsText(sheet, payload, ['div', 'span', 'h2', 'button']);
  });

  test.each(PAYLOADS)('passcode gate label and server error: %s', async (payload) => {
    const { 'passcode-gate': gate } = installDom({ 'passcode-gate': 'div' });
    const { showViewGate } = require('../public/js/passcode-gate.js');
    showViewGate({ label: payload, onUnlock: async () => { throw new Error(payload); } });
    const input = gate.querySelector('input');
    input.value = 'guess';
    input.select = () => {};
    await gate.querySelector('form').listeners.submit({ preventDefault() {} });
    expect(gate.querySelector('.passcode-error').textContent).toBe(payload);
    expectRenderedAsText(gate, payload, ['div', 'h1', 'p', 'form', 'input', 'button']);
  });
});

describe('Phase E1: no HTML or script sinks in shipped code', () => {
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const scripts = listFiles(path.join(PUBLIC_DIR, 'js'), '.js')
    .map((file) => [path.relative(PUBLIC_DIR, file).split(path.sep).join('/'), stripComments(fs.readFileSync(file, 'utf8'))]);

  test('frontend modules never parse strings as HTML or code', () => {
    const sinks = /innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|document\.write|srcdoc|\beval\s*\(|new\s+Function\b|setAttribute\(\s*['"]on/;
    expect(scripts.length).toBeGreaterThan(20);
    expect(scripts.filter(([, src]) => sinks.test(src)).map(([file]) => file)).toEqual([]);
  });

  test('every value interpolated into a selector is escaped', () => {
    const unescaped = scripts.flatMap(([file, src]) => (
      [...src.matchAll(/querySelector(?:All)?\(\s*`([^`]*)`/g)]
        .flatMap((m) => [...m[1].matchAll(/\$\{([^}]*)\}/g)])
        .filter((m) => !/^(cssEscape|escapeCss|escapeCssValue|CSS\.escape)\(/.test(m[1].trim()))
        .map((m) => `${file}: ${m[1]}`)
    ));
    // Exempt: main.js pick(n) is only called with the literal export field names.
    expect(unescaped).toEqual(['js/main.js: n']);
  });

  test('pages have no inline scripts, inline handlers, or third-party scripts', () => {
    for (const file of listFiles(PUBLIC_DIR, '.html')) {
      const html = fs.readFileSync(file, 'utf8');
      expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      for (const [, attributes, inline] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)) {
        expect(attributes).toMatch(/\bsrc="\/(?!\/)/);
        expect(inline.trim()).toBe('');
      }
    }
  });
});

describe('Phase E1: hostile data over HTTP', () => {
  test('the API returns stored markup as inert JSON and page shells never embed village data', async () => {
    await runMigrations(pool);
    const [payload] = PAYLOADS;
    const { rows } = await pool.query(
      `INSERT INTO tree (slug, title_en, moderation_enabled) VALUES ('hostile', $1, FALSE) RETURNING id`, [payload]
    );
    const created = await request(app).post('/api/v/hostile/persons').set('Content-Type', 'application/json')
      .send({ name_en: payload });
    expect(created.status).toBe(201);
    expect(rows).toHaveLength(1);

    const api = await request(app).get('/api/v/hostile/tree');
    expect(api.headers['content-type']).toMatch(/^application\/json/);
    expect(api.headers['x-content-type-options']).toBe('nosniff');
    expect(api.body.tree.title_en).toBe(payload);
    expect(api.body.persons[0].name_en).toBe(payload);

    for (const url of ['/hostile', '/hostile/admin']) {
      const page = await request(app).get(url);
      expect(page.status).toBe(200);
      expect(page.text).not.toContain(payload);
      expect(page.headers['content-security-policy']).toMatch(/script-src 'self'(;|$)/);
    }
  });
});
