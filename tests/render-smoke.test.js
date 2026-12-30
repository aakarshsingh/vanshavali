// Render smoke test: exercises the real browser render path (node-metrics +
// tree-layout + tree-render) against a minimal DOM stub in plain Node.

const fs = require('fs');
const path = require('path');

function matchSel(el, sel) {
  if (sel.startsWith('.')) return (el.attributes.class || '').split(/\s+/).includes(sel.slice(1));
  if (sel.startsWith('#')) return el.attributes.id === sel.slice(1);
  return el.tag === sel;
}

function walk(el, sel, out) {
  for (const c of el.children) {
    if (matchSel(c, sel)) out.push(c);
    walk(c, sel, out);
  }
  return out;
}

function mk(tag) {
  return {
    tag,
    children: [],
    attributes: {},
    style: {},
    textContent: '',
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] !== undefined ? this.attributes[k] : null; },
    removeAttribute(k) { delete this.attributes[k]; },
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
    get firstChild() { return this.children[0] || null; },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    addEventListener() {},
    querySelector(s) { const o = []; walk(this, s, o); return o[0] || null; },
    querySelectorAll(s) { const o = []; walk(this, s, o); return o; },
  };
}

function setupDomAndLoad() {
  const svg = mk('svg');
  svg.attributes.id = 'tree-svg';
  const hint = mk('text');
  hint.attributes.id = 'empty-hint';
  svg.appendChild(hint);
  const byId = { 'tree-svg': svg, 'empty-hint': hint };
  global.window = global;
  global.document = {
    getElementById: (id) => byId[id] || null,
    createElementNS: (ns, tag) => mk(tag),
    createElement: () => ({ getContext: () => null }),
    fonts: { ready: Promise.resolve() },
  };
  const code = ['node-metrics.js', 'tree-layout.js', 'tree-render.js']
    .map((f) => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', f), 'utf8'))
    .join('\n');
  // eslint-disable-next-line no-eval
  eval(code);
  return svg;
}

const SYNTHETIC_STATE = {
  lang: 'en',
  tree: { title_en: 'Suryapur Vanshavali', title_hi: 'सूर्यपुर वंशावली' },
  persons: [
    { id: 'F', name_en: 'Mahendra Verma', name_hi: 'महेन्द्र वर्मा', spouse_en: 'Kamla Devi', spouse_hi: 'कमला देवी' },
    { id: 'a', name_en: 'Rajendra Verma', name_hi: 'राजेन्द्र वर्मा', spouse_en: 'Sunita Verma', spouse_hi: 'सुनीता वर्मा' },
    { id: 'b', name_en: 'Meenakshi Joshi', name_hi: 'मीनाक्षी जोशी' },
    { id: 'c', name_en: 'Devendra Verma', name_hi: 'देवेन्द्र वर्मा' },
    { id: 'a1', name_en: 'Ananya Verma', name_hi: 'अनन्या वर्मा', spouse_en: 'Rohan Kulkarni', spouse_hi: 'रोहन कुलकर्णी' },
    { id: 'a2', name_en: 'Siddharth Verma', name_hi: 'सिद्धार्थ वर्मा' },
    { id: 'a3', name_en: 'Pranav Verma', name_hi: 'प्रणव वर्मा' },
  ],
  relationships: [
    { parent_id: 'F', child_id: 'a' },
    { parent_id: 'F', child_id: 'b' },
    { parent_id: 'F', child_id: 'c' },
    { parent_id: 'a', child_id: 'a1' },
    { parent_id: 'a', child_id: 'a2' },
    { parent_id: 'a', child_id: 'a3' },
  ],
};

describe('renderTree (smoke)', () => {
  test('renders one node group per person without throwing', () => {
    const svg = setupDomAndLoad();
    expect(() => window.renderTree(SYNTHETIC_STATE)).not.toThrow();
    expect(svg.querySelectorAll('.node').length).toBe(SYNTHETIC_STATE.persons.length);
  });

  test('couples get a group container and generation bands render', () => {
    const svg = setupDomAndLoad();
    window.renderTree(SYNTHETIC_STATE);
    expect(svg.querySelectorAll('.couple-bg').length).toBe(3);
    expect(svg.querySelectorAll('.gen-bands').length).toBe(1);
  });

  test('edit icon per box and collapse toggle per parent', () => {
    const svg = setupDomAndLoad();
    window.renderTree(SYNTHETIC_STATE);
    expect(svg.querySelectorAll('.aff-edit').length).toBe(10);
    expect(svg.querySelectorAll('.collapse-toggle').length).toBe(2);
  });

  test('renders public/demo/seed.json with ancestor strip in EN and HI', () => {
    const seedPath = path.join(__dirname, '..', 'public', 'demo', 'seed.json');
    const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
    const svg = setupDomAndLoad();

    const tree = {
      title_en: seed.title_en,
      title_hi: seed.title_hi,
      ancestor_era_caption: seed.ancestor_era_caption,
    };

    expect(() => window.renderTree({
      lang: 'en',
      tree,
      persons: seed.persons,
      relationships: seed.relationships,
    })).not.toThrow();
    expect(svg.querySelectorAll('.ancestor-strip').length).toBe(1);
    expect(svg.querySelectorAll('.node').length).toBe(seed.persons.length - 3);

    expect(() => window.renderTree({
      lang: 'hi',
      tree,
      persons: seed.persons,
      relationships: seed.relationships,
    })).not.toThrow();
    expect(svg.querySelectorAll('.ancestor-strip').length).toBe(1);
  });

  describe('language, ancestor strip, and collapse', () => {
    const FAMILY = {
      persons: [
        { id: 'e1', name_en: 'Hariprasad', name_hi: 'हरिप्रसाद' },
        { id: 'e2', name_en: 'Dinanath' },
        ...SYNTHETIC_STATE.persons,
      ],
      relationships: [
        { parent_id: 'e1', child_id: 'e2' },
        { parent_id: 'e2', child_id: 'F' },
        ...SYNTHETIC_STATE.relationships,
      ],
    };
    const draw = (svg, { lang = 'en', tree = {} } = {}) => {
      const state = {
        ...FAMILY,
        lang,
        tree: { ...SYNTHETIC_STATE.tree, focal_person_id: 'F', ancestor_strip_enabled: true, ...tree },
      };
      window.__state = state; // toggleCollapse redraws from here
      window.renderTree(state);
      return svg;
    };
    const texts = (root, selector) => root.querySelectorAll(selector).map((el) => el.textContent);
    const nodeIds = (svg) => svg.querySelectorAll('.node').map((n) => n.attributes['data-id']).sort();

    afterEach(() => { delete global.__state; });

    test('HI mode shows Hindi names and title, falling back to English where Hindi is missing', () => {
      const svg = draw(setupDomAndLoad(), { lang: 'hi' });
      expect(texts(svg, '.tree-heading')).toEqual(['सूर्यपुर वंशावली']);
      const names = texts(svg, '.name-primary').join(' ');
      expect(names).toContain('महेन्द्र');
      expect(names).not.toMatch(/[A-Za-z]/);
      expect(texts(svg.querySelector('.ancestor-strip'), 'text')).toEqual(['हरिप्रसाद', 'Dinanath']);
    });

    test('the strip shows ancestors oldest first with the era caption only when one is set', () => {
      const withCaption = draw(setupDomAndLoad(), { tree: { ancestor_era_caption: '1865 – 1955' } });
      expect(texts(withCaption, '.ancestor-era')).toEqual(['1865 – 1955']);
      expect(nodeIds(withCaption)).toEqual(['F', 'a', 'a1', 'a2', 'a3', 'b', 'c']);

      const plain = draw(setupDomAndLoad());
      expect(plain.querySelectorAll('.ancestor-era')).toHaveLength(0);
      expect(texts(plain.querySelector('.ancestor-strip'), 'text')).toEqual(['Hariprasad', 'Dinanath']);
    });

    test('with the strip off, ancestors are drawn as ordinary cards', () => {
      const svg = draw(setupDomAndLoad(), { tree: { ancestor_strip_enabled: false } });
      expect(svg.querySelectorAll('.ancestor-strip')).toHaveLength(0);
      expect(nodeIds(svg)).toEqual(['F', 'a', 'a1', 'a2', 'a3', 'b', 'c', 'e1', 'e2']);
    });

    test('collapsing a branch hides only its descendants, and expanding restores them', () => {
      const svg = draw(setupDomAndLoad());
      window.toggleCollapse('a');
      expect(nodeIds(svg)).toEqual(['F', 'a', 'b', 'c']);
      expect(texts(svg, '.collapse-toggle').length).toBe(2);
      expect(svg.querySelectorAll('.collapse-toggle').map((t) => t.children[1].textContent).sort()).toEqual(['+', '−']);

      window.toggleCollapse('F');
      expect(nodeIds(svg)).toEqual(['F']);
      expect(svg.querySelectorAll('.ancestor-strip')).toHaveLength(1);

      window.toggleCollapse('F');
      window.toggleCollapse('a');
      expect(nodeIds(svg)).toEqual(['F', 'a', 'a1', 'a2', 'a3', 'b', 'c']);
    });
  });

  test('empty tree shows the hint and no node groups', () => {
    const svg = setupDomAndLoad();
    window.renderTree({ lang: 'en', tree: null, persons: [], relationships: [] });
    expect(svg.querySelectorAll('.node').length).toBe(0);
  });
});
