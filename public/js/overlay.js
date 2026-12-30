// Optimistic localStorage overlay for anonymous contributors while moderation is ON.
// Keys are namespaced per village slug (`vanshavali:<slug>:client_token` and
// `vanshavali:<slug>:overlay`) so pending edits never bleed across villages.

import { generateClientToken } from './clients/http-village-client.js';
import { getStorageKeys } from './clients/index.js';

function defaultStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function toast(msg) {
  if (typeof document === 'undefined' || !document.body) return;
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('toast--visible');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.classList.remove('toast--visible'); }, 4000);
}

export function createOverlay({ slug = 'mock', storage, client } = {}) {
  const store = storage !== undefined ? storage : defaultStorage();
  const { tokenKey, overlayKey } = getStorageKeys(slug);
  let memoryToken = null;
  let memoryEntries = [];

  function token() {
    if (client && typeof client.getClientToken === 'function') {
      return client.getClientToken();
    }
    if (memoryToken) return memoryToken;
    let t = null;
    if (store) {
      try { t = store.getItem(tokenKey); } catch { t = null; }
    }
    if (!t) {
      t = generateClientToken();
      if (store) {
        try { store.setItem(tokenKey, t); } catch { /* ignore storage errors */ }
      }
    }
    memoryToken = t;
    return t;
  }

  function read() {
    if (!store) return memoryEntries.slice();
    try {
      const raw = store.getItem(overlayKey);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((e) => e && e.id && e.change) : [];
    } catch {
      return memoryEntries.slice();
    }
  }

  function write(entries) {
    memoryEntries = Array.isArray(entries)
      ? entries.filter((e) => e && e.id && e.change).slice()
      : [];
    if (!store) return;
    try {
      store.setItem(overlayKey, JSON.stringify(memoryEntries));
    } catch {
      // Storage blocked or full — keep in memory for the current session
    }
  }

  function add(entry) {
    if (!entry || !entry.id || !entry.change) return;
    const entries = read();
    entries.push(entry);
    write(entries);
  }

  function list() {
    return read();
  }

  function remove(changeId) {
    write(read().filter((e) => e.id !== changeId));
  }

  function clear() {
    write([]);
  }

  function applyOverlay(base) {
    const entries = read();
    let tree = base.tree;
    let persons = [...(base.persons || [])];
    let relationships = [...(base.relationships || [])];

    for (const { id, change } of entries) {
      if (!change) continue;
      const { entity, op_type, target_id, payload = {} } = change;
      if (entity === 'person' && op_type === 'update' && target_id) {
        const { parent_id: nextParentId, ...personPatch } = payload;
        persons = persons.map((p) => (p.id === target_id ? { ...p, ...personPatch, __pending: true } : p));
        if (nextParentId !== undefined) {
          relationships = relationships.filter((r) => r.child_id !== target_id);
          if (nextParentId) {
            relationships.push({
              id: `pending-rel-${id}`,
              parent_id: nextParentId,
              child_id: target_id,
              __pending: true,
            });
          }
        }
      } else if (entity === 'person' && op_type === 'create') {
        const tempId = `pending-${id}`;
        const { parent_id: parentId, ...personFields } = payload;
        persons.push({
          id: tempId,
          gender: 'M',
          ...personFields,
          __pending: true,
          __pendingCreate: true,
        });
        if (parentId) {
          relationships.push({
            id: `pending-rel-${tempId}`,
            parent_id: parentId,
            child_id: tempId,
            __pending: true,
          });
        }
      } else if (entity === 'person' && op_type === 'delete' && target_id) {
        persons = persons.filter((p) => p.id !== target_id);
        relationships = relationships.filter(
          (r) => r.parent_id !== target_id && r.child_id !== target_id
        );
      } else if (entity === 'tree' && op_type === 'update') {
        tree = tree ? { ...tree, ...payload } : tree;
      }
    }
    return { tree, persons, relationships };
  }

  async function reconcile(activeClient = client) {
    const entries = read();
    if (!entries.length || !activeClient || typeof activeClient.myChanges !== 'function') {
      return false;
    }
    let changed = false;
    try {
      const res = await activeClient.myChanges(token());
      const mine = Array.isArray(res) ? res : ((res && res.items) || []);
      const status = {};
      for (const m of mine) status[m.id] = m.status;
      for (const e of entries) {
        const s = status[e.id];
        if (s === 'applied' || s === 'reverted') {
          remove(e.id);
          changed = true;
        } else if (s === 'rejected') {
          remove(e.id);
          changed = true;
          toast('A submitted edit was not approved.');
        }
      }
    } catch (err) {
      console.warn('Overlay reconcile failed:', err.message);
    }
    return changed;
  }

  return { token, add, list, remove, clear, applyOverlay, reconcile, toast };
}
