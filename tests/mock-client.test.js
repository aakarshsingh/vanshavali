const fs = require('fs');
const path = require('path');

const SEED = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'public', 'demo', 'seed.json'), 'utf8')
);

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
    keys() { return Array.from(map.keys()); },
  };
}

describe('Phase B4: Client adapters, LocalMockClient & slug-namespaced storage', () => {
  test('detectVillageSlug resolves /, /mock, /mock/admin, /:slug, /:slug/admin', () => {
    const { detectVillageSlug, isMockSlug, getStorageKeys } = require('../public/js/clients/index.js');
    expect(detectVillageSlug('/')).toBe('mock');
    expect(detectVillageSlug('/mock')).toBe('mock');
    expect(detectVillageSlug('/mock/admin')).toBe('mock');
    expect(detectVillageSlug('/amnaur')).toBe('amnaur');
    expect(detectVillageSlug('/amnaur/admin')).toBe('amnaur');
    expect(isMockSlug('mock')).toBe(true);
    expect(isMockSlug('amnaur')).toBe(false);
    expect(getStorageKeys('amnaur')).toEqual({
      tokenKey: 'vanshavali:amnaur:client_token',
      overlayKey: 'vanshavali:amnaur:overlay',
      mockStateKey: 'vanshavali:mock:state',
    });
  });

  test('LocalMockClient loads seed into sessionStorage with zero /api/ calls and resets cleanly', async () => {
    const { createVillageClient } = require('../public/js/clients/index.js');
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    const calls = [];
    const fetchStub = async (url) => {
      calls.push(url);
      if (url === '/demo/seed.json') {
        return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(SEED)) };
      }
      throw new Error(`Unexpected network request: ${url}`);
    };

    const client = createVillageClient({
      slug: 'mock',
      mode: 'tree',
      storage: localStore,
      sessionStorage: sessionStore,
      fetchImpl: fetchStub,
    });
    expect(client.isMock).toBe(true);

    const data = await client.getTree();
    expect(data.tree.title_en).toBe('Suryapur Vanshavali');
    expect(data.persons).toHaveLength(SEED.persons.length);
    expect(calls).toEqual(['/demo/seed.json']);
    expect(calls.some((u) => u.startsWith('/api'))).toBe(false);

    // Public visibility: living person's birth_year hidden when show_birth_year_living=false;
    // deceased person's years visible when show_years_deceased=true.
    const deceased = data.persons.find((p) => p.name_en === 'Mahendra Verma');
    const living = data.persons.find((p) => p.name_en === 'Rajendra Verma');
    expect(deceased.birth_year).toBe(1944);
    expect(deceased.death_year).toBe(2019);
    expect(living.birth_year).toBeNull();
    expect(living.notes).toBeUndefined();

    // Transliterate returns demoUnavailable with zero extra fetch calls.
    const tr = await client.transliterate('Mahendra');
    expect(tr.demoUnavailable).toBe(true);
    expect(tr.options).toEqual([]);
    expect(calls).toHaveLength(1);

    // Direct admin edit persists in sessionStorage and resetDemo restores original state.
    const adminClient = createVillageClient({
      slug: 'mock',
      mode: 'admin',
      storage: localStore,
      sessionStorage: sessionStore,
      fetchImpl: fetchStub,
    });
    await adminClient.updatePerson(living.id, { name_en: 'Rajendra Verma Edited' });
    const afterEdit = await client.getTree();
    expect(afterEdit.persons.find((p) => p.id === living.id).name_en).toBe('Rajendra Verma Edited');

    await client.resetDemo();
    const afterReset = await client.getTree();
    expect(afterReset.persons.find((p) => p.id === living.id).name_en).toBe('Rajendra Verma');
    expect(calls.some((u) => u.startsWith('/api'))).toBe(false);
  });

  test('LocalMockClient moderation queue: submit, noop, approve, reject, revert, and history', async () => {
    const { LocalMockClient } = require('../public/js/clients/local-mock-client.js');
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    const treeClient = new LocalMockClient({
      mode: 'tree',
      storage: localStore,
      sessionStorage: sessionStore,
      seedData: JSON.parse(JSON.stringify(SEED)),
    });
    const adminClient = new LocalMockClient({
      mode: 'admin',
      storage: localStore,
      sessionStorage: sessionStore,
      seedData: JSON.parse(JSON.stringify(SEED)),
    });

    const target = SEED.persons.find((p) => p.name_en === 'Pranav Verma');
    const token = treeClient.getClientToken();

    // No-op update does not enqueue a change
    const noopRes = await treeClient.submitChange({
      op_type: 'update',
      entity: 'person',
      target_id: target.id,
      payload: { name_en: target.name_en },
      client_token: token,
    });
    expect(noopRes.status).toBe('noop');

    // Submit a real edit
    const queued = await treeClient.submitChange({
      op_type: 'update',
      entity: 'person',
      target_id: target.id,
      payload: { name_en: 'Pranav Kumar Verma' },
      client_token: token,
    });
    expect(queued.status).toBe('pending');
    expect(queued.id).toBeTruthy();

    const mine = await treeClient.myChanges(token);
    expect(mine.some((m) => m.id === queued.id && m.status === 'pending')).toBe(true);

    const pending = await adminClient.listChanges('pending');
    expect(pending).toHaveLength(1);

    // Approve with edited payload
    await adminClient.approve(queued.id, { name_en: 'Pranav K. Verma' });
    const afterApprove = await adminClient.getTree();
    expect(afterApprove.persons.find((p) => p.id === target.id).name_en).toBe('Pranav K. Verma');

    // Applied history contains entry
    const history = await treeClient.appliedChanges();
    expect(history.some((h) => h.id === queued.id && h.status === 'applied')).toBe(true);

    // Revert restores prior value
    await adminClient.revert(queued.id);
    const afterRevert = await adminClient.getTree();
    expect(afterRevert.persons.find((p) => p.id === target.id).name_en).toBe('Pranav Verma');

    // Submit + reject
    const queued2 = await treeClient.submitChange({
      op_type: 'create',
      entity: 'person',
      payload: { name_en: 'Temp Relative', gender: 'M', parent_id: target.id },
      client_token: token,
    });
    await adminClient.reject(queued2.id);
    const rejected = await adminClient.listChanges('rejected');
    expect(rejected.some((r) => r.id === queued2.id)).toBe(true);
  });

  test('LocalMockClient passcode gate hides title when view-locked and revokes on passcode change', async () => {
    const { LocalMockClient } = require('../public/js/clients/local-mock-client.js');
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    const treeClient = new LocalMockClient({
      mode: 'tree',
      storage: localStore,
      sessionStorage: sessionStore,
      seedData: JSON.parse(JSON.stringify(SEED)),
    });
    const adminClient = new LocalMockClient({
      mode: 'admin',
      storage: localStore,
      sessionStorage: sessionStore,
      seedData: JSON.parse(JSON.stringify(SEED)),
    });

    await adminClient.updatePasscode({
      passcode: 'family123',
      require_for_view: true,
      require_for_edit: true,
    });

    const lockedGate = await treeClient.getGate();
    expect(lockedGate.locked).toBe('view');
    expect(lockedGate.label).toBe('Protected Vanshavali');
    expect(lockedGate.title_en).toBeUndefined();

    await expect(treeClient.unlock('wrong')).rejects.toThrow(/Invalid passcode/i);
    await treeClient.unlock('family123');

    const openGate = await treeClient.getGate();
    expect(openGate.locked).toBeNull();
    expect(openGate.view_unlocked).toBe(true);
    expect(openGate.edit_unlocked).toBe(true);

    // Changing passcode increments passcode_version and revokes prior unlock
    await adminClient.updatePasscode({ passcode: 'newpass456' });
    const revokedGate = await treeClient.getGate();
    expect(revokedGate.locked).toBe('view');
  });

  test('HttpVillageClient sends /api/v/:slug paths and X-Client-Token header with getRandomValues fallback', async () => {
    const { HttpVillageClient, generateClientToken } = require('../public/js/clients/http-village-client.js');
    const storage = createMemoryStorage();

    // Verify getRandomValues fallback generates a valid UUID v4
    const fallbackUuid = generateClientToken({
      getRandomValues(arr) {
        for (let i = 0; i < arr.length; i++) arr[i] = i + 1;
        return arr;
      },
    });
    expect(fallbackUuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const seen = [];
    const fetchStub = async (url, opts) => {
      seen.push({ url, opts });
      if (url.endsWith('/changes/applied')) {
        return { ok: true, status: 200, json: async () => ({ items: [{ id: 'c1' }], next_cursor: null }) };
      }
      if (url.endsWith('/persons')) {
        return { ok: true, status: 201, json: async () => ({ id: 'p1', name_en: 'Test' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    const client = new HttpVillageClient('amnaur', { storage, fetchImpl: fetchStub });
    await client.getGate();
    expect(seen[0].url).toBe('/api/v/amnaur/gate');
    expect(seen[0].opts.headers['X-Client-Token']).toMatch(/^[0-9a-f-]{36}$/);

    // createPerson strips legacy tree_id before POSTing to strict Zod endpoint
    await client.createPerson({ name_en: 'Test', tree_id: 'legacy-ignored' });
    const body = JSON.parse(seen[1].opts.body);
    expect(body).toEqual({ name_en: 'Test' });

    const applied = await client.appliedChanges();
    expect(applied).toEqual([{ id: 'c1' }]);
  });

  test('Overlay storage is isolated per village slug', () => {
    const { createOverlay } = require('../public/js/overlay.js');
    const storage = createMemoryStorage();
    const ovA = createOverlay({ slug: 'amnaur', storage });
    const ovB = createOverlay({ slug: 'demo-b', storage });

    expect(ovA.token()).not.toBe(ovB.token());
    ovA.add({ id: 'ch-1', change: { entity: 'person', op_type: 'create', payload: { name_en: 'A Only' } } });
    expect(ovA.list()).toHaveLength(1);
    expect(ovB.list()).toHaveLength(0);
    expect(storage.keys().sort()).toEqual([
      'vanshavali:amnaur:client_token',
      'vanshavali:amnaur:overlay',
      'vanshavali:demo-b:client_token',
    ]);
  });

  test('sidebar applyAdminTier toggles fields non-destructively so mid-session unlock works', () => {
    const { applyAdminTier } = require('../public/js/sidebar.js');
    const makeInput = () => ({ disabled: false, value: '' });
    const makeGroup = (classes, inputs) => ({
      classes,
      hidden: false,
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      querySelectorAll() { return inputs; },
      classList: { contains(c) { return classes.includes(c); } },
      removed: false,
      remove() { this.removed = true; },
    });

    const notesInput = makeInput();
    const birthInput = makeInput();
    const notesGroup = makeGroup(['form-group', 'admin-only'], [notesInput]);
    const yearGroup = makeGroup(['form-group', 'admin-only', 'year-tier'], [birthInput]);
    const docStub = {
      querySelectorAll(sel) {
        if (sel === '#person-form .admin-only') return [notesGroup, yearGroup];
        return [];
      },
    };

    // Public with showYearsDeceased=false -> both hidden, neither removed
    applyAdminTier({ admin: false, showYearsDeceased: false, showBirthYearLiving: false }, docStub);
    expect(notesGroup.removed).toBe(false);
    expect(yearGroup.removed).toBe(false);
    expect(notesGroup.hidden).toBe(true);
    expect(yearGroup.hidden).toBe(true);
    expect(notesInput.disabled).toBe(true);
    expect(birthInput.disabled).toBe(true);

    // Mid-session setting or admin unlock -> year/admin fields re-enabled without reload
    applyAdminTier({ admin: false, showYearsDeceased: true, showBirthYearLiving: false }, docStub);
    expect(notesGroup.hidden).toBe(true);
    expect(yearGroup.hidden).toBe(false);
    expect(birthInput.disabled).toBe(false);

    applyAdminTier({ admin: true, showYearsDeceased: false, showBirthYearLiving: false }, docStub);
    expect(notesGroup.hidden).toBe(false);
    expect(yearGroup.hidden).toBe(false);
    expect(notesInput.disabled).toBe(false);
    expect(birthInput.disabled).toBe(false);
  });

  test('transliterate in demo mode renders demo-unavailable message with zero network calls', () => {
    const { attachTransliterate, DEMO_UNAVAILABLE_MSG } = require('../public/js/transliterate.js');
    const prevDoc = global.document;
    const created = [];
    global.document = {
      createElement(tag) {
        const el = { tag, className: '', textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
        created.push(el);
        return el;
      },
    };
    try {
      const container = {
        children: [],
        textContent: '',
        appendChild(c) { this.children.push(c); return c; },
      };
      const listeners = {};
      const inputEl = {
        value: 'Mahendra',
        nextElementSibling: container,
        addEventListener(ev, fn) { listeners[ev] = fn; },
      };
      const outputEl = { value: '', dispatchEvent() {} };
      let called = false;

      attachTransliterate(inputEl, outputEl, {
        isMock: true,
        translit: () => { called = true; return Promise.resolve({ options: ['महेन्द्र'] }); },
      });

      expect(container.children[0].textContent).toBe(DEMO_UNAVAILABLE_MSG);
      listeners.input({ isComposing: false });
      expect(called).toBe(false);
      expect(container.children[0].textContent).toBe(DEMO_UNAVAILABLE_MSG);
    } finally {
      global.document = prevDoc;
    }
  });
});
