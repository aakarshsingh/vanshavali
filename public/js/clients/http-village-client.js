// HTTP client adapter for real villages mounted at /api/v/:slug/*.
// Sends X-Client-Token with crypto.randomUUID / crypto.getRandomValues fallback
// and namespaces client storage per village slug.

export function generateClientToken(cryptoObj) {
  const c = cryptoObj || (typeof globalThis !== 'undefined' ? globalThis.crypto : null);
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID();
  }
  if (c && typeof c.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('Secure UUID generator unavailable');
}

function defaultStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function stripUndefinedKeys(obj, omitKeys = []) {
  const omit = new Set(omitKeys);
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (!omit.has(k) && v !== undefined) out[k] = v;
  }
  return out;
}

export class HttpVillageClient {
  constructor(slug, options = {}) {
    if (!slug || typeof slug !== 'string') {
      throw new Error('Village slug is required');
    }
    this.slug = slug.toLowerCase();
    this.isMock = false;
    this.baseUrl = `/api/v/${encodeURIComponent(this.slug)}`;
    this.storage = options.storage !== undefined ? options.storage : defaultStorage();
    this.fetchImpl = options.fetchImpl || ((url, opts) => globalThis.fetch(url, opts));
    this.tokenKey = `vanshavali:${this.slug}:client_token`;
    this._memoryToken = null;
  }

  getClientToken() {
    if (this._memoryToken) return this._memoryToken;
    let token = null;
    if (this.storage) {
      try {
        token = this.storage.getItem(this.tokenKey);
      } catch {
        token = null;
      }
    }
    if (!token) {
      token = generateClientToken();
      if (this.storage) {
        try {
          this.storage.setItem(this.tokenKey, token);
        } catch {
          // Storage blocked (e.g. Safari private mode) — keep in memory for session
        }
      }
    }
    this._memoryToken = token;
    return token;
  }

  async _request(path, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      'X-Client-Token': options.clientToken || this.getClientToken(),
      ...(options.headers || {}),
    };
    const fetchOpts = {
      credentials: 'same-origin',
      method: options.method || 'GET',
      headers,
    };
    if (options.body !== undefined) {
      fetchOpts.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    } else if (fetchOpts.method !== 'GET' && fetchOpts.method !== 'HEAD') {
      fetchOpts.body = '{}';
    }

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, fetchOpts);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const err = new Error(body.error || `HTTP ${res.status}`);
      err.status = res.status;
      if (body.code) err.code = body.code;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  // --- Gate & Passcode ---
  getGate() {
    return this._request('/gate');
  }

  unlock(passcode) {
    return this._request('/unlock', { method: 'POST', body: { passcode } });
  }

  lock() {
    return this._request('/lock', { method: 'POST', body: {} });
  }

  // --- Tree, Persons & Relationships ---
  getTree() {
    return this._request('/tree');
  }

  async listPersons() {
    const data = await this.getTree();
    return (data && data.persons) || [];
  }

  patchTree(data) {
    return this._request('/tree', { method: 'PATCH', body: stripUndefinedKeys(data) });
  }

  createPerson(data) {
    return this._request('/persons', {
      method: 'POST',
      body: stripUndefinedKeys(data, ['tree_id']),
    });
  }

  updatePerson(id, data) {
    return this._request(`/persons/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: stripUndefinedKeys(data, ['tree_id']),
    });
  }

  deletePerson(id) {
    return this._request(`/persons/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  createRelationship(parentId, childId) {
    return this._request('/relationships', {
      method: 'POST',
      body: { parent_id: parentId, child_id: childId },
    });
  }

  deleteRelationship(id) {
    return this._request(`/relationships/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  // --- Transliterate ---
  transliterate(text) {
    return this._request('/transliterate', { method: 'POST', body: { text } });
  }

  // --- Settings & Lineage ---
  getSettings() {
    return this._request('/settings');
  }

  updateSettings(data) {
    return this._request('/settings', { method: 'PATCH', body: stripUndefinedKeys(data) });
  }

  setModeration(enabled) {
    return this.updateSettings({ moderation_enabled: Boolean(enabled) });
  }

  setShowYearsDeceased(enabled) {
    return this.updateSettings({ show_years_deceased: Boolean(enabled) });
  }

  setShowBirthYearLiving(enabled) {
    return this.updateSettings({ show_birth_year_living: Boolean(enabled) });
  }

  updatePasscode(data) {
    return this._request('/settings/passcode', { method: 'PUT', body: stripUndefinedKeys(data) });
  }

  getLineage() {
    return this._request('/lineage');
  }

  setLineage(ancestors) {
    return this._request('/lineage', { method: 'PUT', body: { ancestors } });
  }

  // --- Auth ---
  async authStatus() {
    const res = await this._request('/auth/status');
    return {
      ...res,
      authed: res.is_village_admin === true,
      needsSetup: false,
    };
  }

  status() {
    return this.authStatus();
  }

  login(username, password) {
    return this._request('/auth/login', { method: 'POST', body: { username, password } });
  }

  logout() {
    return this._request('/auth/logout', { method: 'POST', body: {} });
  }

  me() {
    return this._request('/auth/me');
  }

  // --- Moderation Queue & History ---
  submitChange(change) {
    const body = stripUndefinedKeys(change);
    if (!body.client_token) delete body.client_token;
    return this._request('/changes', { method: 'POST', body });
  }

  async myChanges(token) {
    const res = await this._request('/changes/mine', { clientToken: token || this.getClientToken() });
    return Array.isArray(res) ? res : (res.items || []);
  }

  listAppliedChangesPage(opts = {}) {
    const params = new URLSearchParams();
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.cursor) params.set('cursor', String(opts.cursor));
    const qs = params.toString();
    return this._request(`/changes/applied${qs ? `?${qs}` : ''}`);
  }

  async appliedChanges(opts = {}) {
    const res = await this.listAppliedChangesPage(opts);
    return Array.isArray(res) ? res : (res.items || []);
  }

  listChangesPage(status = 'pending', opts = {}) {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.cursor) params.set('cursor', String(opts.cursor));
    return this._request(`/changes?${params.toString()}`);
  }

  async listChanges(status = 'pending', opts = {}) {
    const res = await this.listChangesPage(status, opts);
    return Array.isArray(res) ? res : (res.items || []);
  }

  approve(id, payload) {
    const body = payload !== undefined ? { payload } : {};
    return this._request(`/changes/${encodeURIComponent(id)}/approve`, { method: 'POST', body });
  }

  reject(id) {
    return this._request(`/changes/${encodeURIComponent(id)}/reject`, { method: 'POST', body: {} });
  }

  revert(id) {
    return this._request(`/changes/${encodeURIComponent(id)}/revert`, { method: 'POST', body: {} });
  }
}
