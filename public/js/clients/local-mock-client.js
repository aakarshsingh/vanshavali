// 100% browser-only adapter powering /mock and /mock/admin.
// Backed strictly by sessionStorage + static /demo/seed.json with zero /api/ calls.

import { generateClientToken } from './http-village-client.js';

export const MOCK_STATE_KEY = 'vanshavali:mock:state';
const SEED_URL = '/demo/seed.json';
const PROTECTED_LABEL = 'Protected Vanshavali';
const PERSON_FIELDS = ['name_en', 'name_hi', 'birth_year', 'death_year', 'deceased', 'gender', 'sequence', 'spouse_en', 'spouse_hi', 'spouse_birth_year', 'spouse_death_year', 'spouse_deceased', 'spouse_gender', 'notes'];
const TREE_FIELDS = ['title_en', 'title_hi', 'focal_person_id', 'ancestor_strip_enabled', 'ancestor_era_caption'];
const SETTINGS_FIELDS = ['moderation_enabled', 'show_years_deceased', 'show_birth_year_living', ...TREE_FIELDS];

const clone = (v) => JSON.parse(JSON.stringify(v));
const norm = (v) => (v === '' || v === null || v === undefined ? null : v);
const makeErr = (status, msg) => Object.assign(new Error(msg), { status });
const defaultStore = (k) => { try { return typeof window !== 'undefined' ? window[k] : null; } catch { return null; } };
const pickFields = (src, keys, out = {}) => { for (const k of keys) if (src && src[k] !== undefined) out[k] = src[k]; return out; };
const passcodeSummary = (pc) => ({ has_passcode: Boolean(pc.value), require_for_view: pc.require_for_view, require_for_edit: pc.require_for_edit, passcode_version: pc.passcode_version });

function diffFields(before, payload, keys) {
  const out = {};
  for (const k of keys) {
    if (payload[k] === undefined) continue;
    const inc = k === 'name_en' && typeof payload[k] === 'string' ? payload[k].trim() : payload[k];
    const a = norm(inc);
    const b = norm(before[k]);
    if (a !== b && (a === null || b === null || String(a) !== String(b))) out[k] = inc;
  }
  return out;
}

function redactYears(obj, bk, dk, decKey, { showYearsDeceased, showBirthYearLiving }) {
  if (obj[decKey] === true || obj[dk] != null) { if (!showYearsDeceased) { obj[bk] = null; obj[dk] = null; } }
  else { obj[bk] = showBirthYearLiving ? (obj[bk] ?? null) : null; obj[dk] = null; }
}

function serializeMockPerson(person, opts) {
  const p = clone(person);
  if (opts.isAdmin) return p;
  delete p.notes;
  redactYears(p, 'birth_year', 'death_year', 'deceased', opts);
  redactYears(p, 'spouse_birth_year', 'spouse_death_year', 'spouse_deceased', opts);
  return p;
}

function wouldCycle(relationships, parentId, childId) {
  if (parentId === childId) return true;
  const kids = new Map();
  for (const r of relationships) (kids.get(r.parent_id) || kids.set(r.parent_id, []).get(r.parent_id)).push(r.child_id);
  const stack = [childId];
  const seen = new Set();
  while (stack.length) {
    const cur = stack.pop();
    if (cur === parentId) return true;
    if (!seen.has(cur)) { seen.add(cur); for (const n of (kids.get(cur) || [])) stack.push(n); }
  }
  return false;
}

function buildStateFromSeed(seed) {
  return {
    tree: {
      id: 'mock-tree', slug: 'mock', title_en: seed.title_en || 'Vanshavali', title_hi: seed.title_hi || 'वंशावली',
      focal_person_id: seed.focal_person_id || null, ancestor_strip_enabled: true, ancestor_era_caption: seed.ancestor_era_caption || null,
      moderation_enabled: true, show_years_deceased: true, show_birth_year_living: false,
    },
    passcode: { value: null, require_for_view: false, require_for_edit: false, passcode_version: 1, unlocked_version: null },
    admin_authed: true,
    persons: (seed.persons || []).map((p) => ({ gender: 'M', deceased: false, spouse_deceased: false, ...clone(p) })),
    relationships: (seed.relationships || []).map((r, i) => ({ id: r.id || `mock-rel-${i + 1}`, parent_id: r.parent_id, child_id: r.child_id })),
    changes: [],
  };
}

function removePerson(state, id) {
  state.persons = state.persons.filter((p) => p.id !== id);
  state.relationships = state.relationships.filter((r) => r.parent_id !== id && r.child_id !== id);
}

function requireChange(state, id, expectedStatus) {
  const row = state.changes.find((c) => c.id === id);
  if (!row) throw makeErr(404, 'Change request not found');
  if (row.status !== expectedStatus) throw makeErr(409, `Change request is not ${expectedStatus}`);
  return row;
}

function applyCreatePerson(state, payload) {
  if (!payload || !String(payload.name_en || '').trim()) throw makeErr(400, 'name_en is required');
  const p = pickFields(payload, PERSON_FIELDS, { id: generateClientToken(), gender: 'M', deceased: false, spouse_deceased: false });
  p.name_en = String(p.name_en).trim();
  state.persons.push(p);
  if (payload.parent_id) state.relationships.push({ id: generateClientToken(), parent_id: payload.parent_id, child_id: p.id });
  return clone(p);
}

function applyUpdatePerson(state, id, payload) {
  const idx = state.persons.findIndex((p) => p.id === id);
  if (idx === -1) throw makeErr(404, 'Person not found');
  const before = clone(state.persons[idx]);
  const diff = diffFields(before, payload || {}, PERSON_FIELDS);
  if (Object.keys(diff).length === 0) return { noop: true, before, after: before, diff };
  state.persons[idx] = { ...before, ...diff };
  return { noop: false, before, after: clone(state.persons[idx]), diff };
}

function applyDeletePerson(state, id) {
  const person = state.persons.find((p) => p.id === id);
  if (!person) throw makeErr(404, 'Person not found');
  const relationships = clone(state.relationships.filter((r) => r.parent_id === id || r.child_id === id));
  removePerson(state, id);
  return { person: clone(person), relationships };
}

function summarizePublicChange(state, c) {
  const opts = { isAdmin: false, showYearsDeceased: state.tree.show_years_deceased === true, showBirthYearLiving: state.tree.show_birth_year_living === true };
  if (c.entity === 'person' && c.op_type === 'create') return { type: 'create', after: c.after_snapshot ? serializeMockPerson(c.after_snapshot, opts) : {} };
  if (c.entity === 'person' && c.op_type === 'delete') {
    const raw = (c.before_snapshot && c.before_snapshot.person) || c.before_snapshot;
    return { type: 'delete', before: raw ? serializeMockPerson(raw, opts) : {} };
  }
  if (c.entity === 'person' && c.op_type === 'update') {
    const b = c.before_snapshot ? serializeMockPerson(c.before_snapshot, opts) : {};
    const a = c.after_snapshot ? serializeMockPerson(c.after_snapshot, opts) : {};
    const changed = {};
    for (const k of PERSON_FIELDS) if (k !== 'notes' && b[k] !== a[k]) changed[k] = { from: b[k], to: a[k] };
    return { type: 'update', identity: { name_en: a.name_en || b.name_en, name_hi: a.name_hi || b.name_hi }, changed };
  }
  if (c.entity === 'tree') {
    const changed = {};
    for (const k of TREE_FIELDS) if (c.before_snapshot && c.after_snapshot && c.before_snapshot[k] !== c.after_snapshot[k]) changed[k] = { from: c.before_snapshot[k], to: c.after_snapshot[k] };
    return { type: 'update', changed };
  }
  return { type: c.op_type };
}

export class LocalMockClient {
  constructor(options = {}) {
    Object.assign(this, {
      slug: 'mock', isMock: true, mode: options.mode === 'admin' ? 'admin' : 'tree',
      sessionStorage: options.sessionStorage !== undefined ? options.sessionStorage : defaultStore('sessionStorage'),
      storage: options.storage !== undefined ? options.storage : defaultStore('localStorage'),
      fetchImpl: options.fetchImpl || ((url, opts) => globalThis.fetch(url, opts)),
      _seedData: options.seedData || null, _memoryState: null, _memoryToken: null,
      tokenKey: 'vanshavali:mock:client_token', overlayKey: 'vanshavali:mock:overlay',
    });
  }
  getClientToken() {
    if (this._memoryToken) return this._memoryToken;
    let t = null;
    try { t = this.storage ? this.storage.getItem(this.tokenKey) : null; } catch { t = null; }
    if (!t) { t = generateClientToken(); try { if (this.storage) this.storage.setItem(this.tokenKey, t); } catch { /* ignore */ } }
    this._memoryToken = t;
    return t;
  }
  _isAdmin(state) { return this.mode === 'admin' && state.admin_authed !== false; }
  async _loadSeed() {
    if (this._seedData) return clone(this._seedData);
    const res = await this.fetchImpl(SEED_URL, { credentials: 'same-origin' });
    if (!res.ok) throw makeErr(res.status || 500, 'Could not load demo family seed');
    this._seedData = await res.json();
    return clone(this._seedData);
  }
  async _readState() {
    if (this.sessionStorage) {
      try { const raw = this.sessionStorage.getItem(MOCK_STATE_KEY); if (raw) { this._memoryState = JSON.parse(raw); return this._memoryState; } } catch { /* fall through */ }
    } else if (this._memoryState) return this._memoryState;
    const fresh = buildStateFromSeed(await this._loadSeed());
    this._writeState(fresh);
    return fresh;
  }
  _writeState(state) {
    this._memoryState = state;
    try { if (this.sessionStorage) this.sessionStorage.setItem(MOCK_STATE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
  }
  _gateInfo(state) {
    const admin = this._isAdmin(state);
    const pc = state.passcode;
    const unlocked = Boolean(pc.value && pc.unlocked_version === pc.passcode_version);
    return { admin, viewLocked: !admin && pc.require_for_view && Boolean(pc.value) && !unlocked, editLocked: !admin && pc.require_for_edit && Boolean(pc.value) && !unlocked };
  }
  _assertView(state) { if (this._gateInfo(state).viewLocked) throw makeErr(401, 'Passcode required to view'); }
  _assertEdit(state) { const g = this._gateInfo(state); if (g.viewLocked || g.editLocked) throw makeErr(401, 'Passcode required to edit'); }
  async _mutate(fn, requireEdit = true) {
    const state = await this._readState();
    if (requireEdit) this._assertEdit(state);
    const result = fn(state);
    this._writeState(state);
    return result;
  }
  _recordApplied(state, op_type, entity, target_id, payload, before_snapshot, after_snapshot) {
    const now = new Date().toISOString();
    state.changes.unshift({ id: generateClientToken(), op_type, entity, target_id, payload: clone(payload || {}), before_snapshot, after_snapshot, status: 'applied', client_token: null, resolved_by_username: this._isAdmin(state) ? 'demo-admin' : null, submitted_at: now, resolved_at: now });
  }

  async resetDemo() {
    this._memoryState = null;
    try { if (this.sessionStorage) this.sessionStorage.removeItem(MOCK_STATE_KEY); } catch { /* ignore */ }
    try { if (this.storage) this.storage.removeItem(this.overlayKey); } catch { /* ignore */ }
    this._writeState(buildStateFromSeed(await this._loadSeed()));
    return this.getTree();
  }

  async getGate() {
    const state = await this._readState();
    const g = this._gateInfo(state);
    const pc = state.passcode;
    if (g.viewLocked) return { locked: 'view', label: PROTECTED_LABEL, require_for_view: true, require_for_edit: pc.require_for_edit, view_unlocked: false, edit_unlocked: false, is_admin: false };
    return { locked: g.editLocked ? 'edit' : null, slug: 'mock', title_en: state.tree.title_en, title_hi: state.tree.title_hi, require_for_view: pc.require_for_view, require_for_edit: pc.require_for_edit, view_unlocked: true, edit_unlocked: !g.editLocked, is_admin: g.admin };
  }

  unlock(passcode) {
    return this._mutate((state) => {
      if (!state.passcode.value || String(passcode) !== state.passcode.value) throw makeErr(401, 'Invalid passcode');
      state.passcode.unlocked_version = state.passcode.passcode_version;
      return { unlocked: true, view_unlocked: true, edit_unlocked: true };
    }, false);
  }
  lock() { return this._mutate((s) => { s.passcode.unlocked_version = null; return { ok: true }; }, false); }

  async getTree() {
    const state = await this._readState();
    this._assertView(state);
    const opts = { isAdmin: this._isAdmin(state), showYearsDeceased: state.tree.show_years_deceased === true, showBirthYearLiving: state.tree.show_birth_year_living === true };
    return { tree: clone(state.tree), persons: state.persons.map((p) => serializeMockPerson(p, opts)), relationships: clone(state.relationships) };
  }
  async listPersons() { return (await this.getTree()).persons; }

  patchTree(data) {
    return this._mutate((state) => {
      const before = clone(state.tree);
      pickFields(data, TREE_FIELDS, state.tree);
      this._recordApplied(state, 'update', 'tree', state.tree.id, data, before, clone(state.tree));
      return { tree: clone(state.tree) };
    });
  }
  createPerson(data) { return this._mutate((state) => { const p = applyCreatePerson(state, data); this._recordApplied(state, 'create', 'person', p.id, data, null, p); return p; }); }
  updatePerson(id, data) { return this._mutate((state) => { const r = applyUpdatePerson(state, id, data); if (!r.noop) this._recordApplied(state, 'update', 'person', id, r.diff, r.before, r.after); return r.after; }); }
  deletePerson(id) { return this._mutate((state) => { const snap = applyDeletePerson(state, id); this._recordApplied(state, 'delete', 'person', id, {}, snap, null); return { deleted: id }; }); }

  createRelationship(parentId, childId) {
    return this._mutate((state) => {
      if (wouldCycle(state.relationships, parentId, childId)) throw makeErr(400, 'Relationship would create a cycle');
      const rel = { id: generateClientToken(), parent_id: parentId, child_id: childId };
      state.relationships.push(rel);
      this._recordApplied(state, 'create', 'relationship', rel.id, { parent_id: parentId, child_id: childId }, null, clone(rel));
      return clone(rel);
    });
  }
  deleteRelationship(id) {
    return this._mutate((state) => {
      const rel = state.relationships.find((r) => r.id === id);
      if (!rel) throw makeErr(404, 'Relationship not found');
      state.relationships = state.relationships.filter((r) => r.id !== id);
      this._recordApplied(state, 'delete', 'relationship', id, {}, clone(rel), null);
      return { deleted: id };
    });
  }

  async transliterate() { return { options: [], demoUnavailable: true }; }
  async getSettings() {
    const state = await this._readState();
    this._assertView(state);
    const base = clone(state.tree);
    return this._isAdmin(state) ? { ...base, passcode: passcodeSummary(state.passcode) } : base;
  }
  async updateSettings(data) { await this._mutate((s) => pickFields(data, SETTINGS_FIELDS, s.tree), false); return this.getSettings(); }
  setModeration(v) { return this.updateSettings({ moderation_enabled: Boolean(v) }); }
  setShowYearsDeceased(v) { return this.updateSettings({ show_years_deceased: Boolean(v) }); }
  setShowBirthYearLiving(v) { return this.updateSettings({ show_birth_year_living: Boolean(v) }); }

  updatePasscode(data = {}) {
    return this._mutate((state) => {
      const pc = state.passcode;
      if (data.clear_passcode) { Object.assign(pc, { value: null, require_for_view: false, require_for_edit: false, unlocked_version: null }); pc.passcode_version += 1; }
      else {
        if (typeof data.passcode === 'string' && data.passcode.length > 0) {
          if (data.passcode.length < 4) throw makeErr(400, 'Passcode must be at least 4 characters');
          Object.assign(pc, { value: data.passcode, unlocked_version: null });
          pc.passcode_version += 1;
        }
        if (data.require_for_view !== undefined) pc.require_for_view = Boolean(data.require_for_view);
        if (data.require_for_edit !== undefined) pc.require_for_edit = Boolean(data.require_for_edit);
        if ((pc.require_for_view || pc.require_for_edit) && !pc.value) throw makeErr(400, 'Set a passcode before enabling View or Edit protection');
      }
      return { passcode: passcodeSummary(pc) };
    }, false);
  }

  async getLineage() {
    const state = await this._readState();
    const byId = Object.fromEntries(state.persons.map((p) => [p.id, p]));
    const parentOf = {};
    const childrenOf = {};
    for (const r of state.relationships) { parentOf[r.child_id] = r.parent_id; (childrenOf[r.parent_id] = childrenOf[r.parent_id] || []).push(r.child_id); }
    const focal = state.tree.focal_person_id ? byId[state.tree.focal_person_id] : null;
    const chain = [];
    if (focal) {
      let cur = parentOf[focal.id];
      const seen = new Set([focal.id]);
      while (cur && !seen.has(cur) && (childrenOf[cur] || []).length === 1) { seen.add(cur); if (byId[cur]) chain.unshift(clone(byId[cur])); cur = parentOf[cur]; }
    }
    return { ancestors: chain, focal: focal ? clone(focal) : null };
  }

  async setLineage(ancestors) {
    const { ancestors: oldChain, focal } = await this.getLineage();
    if (!focal) throw makeErr(400, 'Focal person not found');
    await this._mutate((state) => {
      const keepIds = new Set((ancestors || []).filter((a) => a.id).map((a) => a.id));
      for (const a of oldChain) {
        if (!keepIds.has(a.id)) state.persons = state.persons.filter((p) => p.id !== a.id);
        state.relationships = state.relationships.filter((r) => r.parent_id !== a.id && r.child_id !== a.id);
      }
      const newChain = (ancestors || []).map((item) => {
        const fields = { name_en: item.name_en.trim(), name_hi: item.name_hi || null, birth_year: item.birth_year ?? null, death_year: item.death_year ?? null, deceased: item.deceased !== false };
        let p = item.id ? state.persons.find((x) => x.id === item.id) : null;
        if (p) Object.assign(p, fields); else { p = { id: generateClientToken(), gender: 'M', ...fields }; state.persons.push(p); }
        return p;
      });
      for (let i = 0; i < newChain.length; i++) state.relationships.push({ id: generateClientToken(), parent_id: newChain[i].id, child_id: i < newChain.length - 1 ? newChain[i + 1].id : focal.id });
    }, false);
    return this.getLineage();
  }

  async authStatus() { const authed = this._isAdmin(await this._readState()); return { authed, is_village_admin: authed, username: authed ? 'demo-admin' : null, role: authed ? 'village_admin' : null, needsSetup: false }; }
  status() { return this.authStatus(); }
  login() { return this._mutate((s) => { s.admin_authed = true; return { username: 'demo-admin', role: 'village_admin' }; }, false); }
  logout() { return this._mutate((s) => { s.admin_authed = false; return { ok: true }; }, false); }
  async me() { if (!(await this.authStatus()).authed) throw makeErr(401, 'Authentication required'); return { id: 'demo-admin', username: 'demo-admin', role: 'village_admin' }; }

  submitChange(change) {
    return this._mutate((state) => {
      const { op_type, entity, target_id = null, payload = {}, client_token, submitter_note } = change || {};
      let safePayload = clone(payload || {});
      if (entity === 'person' && op_type === 'update' && target_id) {
        const cur = state.persons.find((p) => p.id === target_id);
        if (!cur) throw makeErr(404, 'Person not found');
        const diff = diffFields(cur, safePayload, PERSON_FIELDS);
        if (safePayload.parent_id !== undefined) diff.parent_id = safePayload.parent_id;
        if (Object.keys(diff).length === 0) return { status: 'noop' };
        safePayload = diff;
      }
      const row = { id: generateClientToken(), op_type, entity, target_id, payload: safePayload, before_snapshot: null, after_snapshot: null, status: 'pending', client_token: client_token || this.getClientToken(), submitter_note: submitter_note || null, submitted_at: new Date().toISOString(), resolved_at: null };
      state.changes.unshift(row);
      return { id: row.id, status: 'pending' };
    });
  }

  async myChanges(token) { const s = await this._readState(); return clone(s.changes.filter((c) => c.client_token === (token || this.getClientToken()))); }
  async listChangesPage(status = 'pending') { const s = await this._readState(); return { items: clone(s.changes.filter((c) => c.status === status)), next_cursor: null }; }
  async listChanges(status = 'pending') { return (await this.listChangesPage(status)).items; }
  async appliedChanges() { return (await this.listAppliedChangesPage()).items; }
  async listAppliedChangesPage() {
    const state = await this._readState();
    this._assertView(state);
    return { items: state.changes.filter((c) => c.status === 'applied' || c.status === 'reverted').map((c) => ({ id: c.id, op_type: c.op_type, entity: c.entity, status: c.status, resolved_at: c.resolved_at, summary: summarizePublicChange(state, c) })), next_cursor: null };
  }

  approve(id, editedPayload) {
    return this._mutate((state) => {
      const row = requireChange(state, id, 'pending');
      const payload = editedPayload !== undefined ? clone(editedPayload) : clone(row.payload || {});
      if (row.entity === 'person' && row.op_type === 'create') { const p = applyCreatePerson(state, payload); row.target_id = p.id; row.after_snapshot = p; }
      else if (row.entity === 'person' && row.op_type === 'update') { const r = applyUpdatePerson(state, row.target_id, payload); row.before_snapshot = r.before; row.after_snapshot = r.after; }
      else if (row.entity === 'person' && row.op_type === 'delete') { row.before_snapshot = applyDeletePerson(state, row.target_id); }
      else if (row.entity === 'tree' && row.op_type === 'update') { row.before_snapshot = clone(state.tree); pickFields(payload, TREE_FIELDS, state.tree); row.after_snapshot = clone(state.tree); }
      Object.assign(row, { payload, status: 'applied', resolved_by_username: 'demo-admin', resolved_at: new Date().toISOString() });
      return { id: row.id, status: 'applied' };
    }, false);
  }

  reject(id) {
    return this._mutate((state) => {
      const row = requireChange(state, id, 'pending');
      Object.assign(row, { status: 'rejected', resolved_by_username: 'demo-admin', resolved_at: new Date().toISOString() });
      return { id: row.id, status: 'rejected' };
    }, false);
  }
  revert(id) {
    return this._mutate((state) => {
      const row = requireChange(state, id, 'applied');
      if (row.entity === 'person' && row.op_type === 'create' && row.target_id) removePerson(state, row.target_id);
      else if (row.entity === 'person' && row.op_type === 'update' && row.before_snapshot && row.after_snapshot) {
        const idx = state.persons.findIndex((p) => p.id === row.target_id);
        if (idx !== -1) for (const k of PERSON_FIELDS) if (row.before_snapshot[k] !== row.after_snapshot[k]) state.persons[idx][k] = row.before_snapshot[k];
      } else if (row.entity === 'person' && row.op_type === 'delete' && row.before_snapshot) {
        const snap = row.before_snapshot.person || row.before_snapshot;
        if (snap && !state.persons.some((p) => p.id === snap.id)) state.persons.push(clone(snap));
        const pIds = new Set(state.persons.map((p) => p.id));
        for (const r of (row.before_snapshot.relationships || [])) if (pIds.has(r.parent_id) && pIds.has(r.child_id)) state.relationships.push(clone(r));
      } else if (row.entity === 'tree' && row.before_snapshot && row.after_snapshot) {
        for (const k of TREE_FIELDS) if (row.before_snapshot[k] !== row.after_snapshot[k]) state.tree[k] = row.before_snapshot[k];
      }
      Object.assign(row, { status: 'reverted', resolved_at: new Date().toISOString() });
      return { id: row.id, status: 'reverted', skipped_relationships: 0 };
    }, false);
  }
}
