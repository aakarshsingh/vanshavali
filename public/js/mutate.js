// Mutation chokepoint. Every tree edit goes through here so we can route it
// either directly (moderation OFF, or the caller is an admin) or into the
// moderation queue (anonymous contributor while moderation is ON).
//
// Returns for the DIRECT path:
//   create/update/delete person -> { persons, relationships }
//   updateTitle                 -> { tree }
// Returns for the QUEUED path:
//   { pending: true, id, change } or { pending: false, noop: true }

function _isQueued() {
  const m = window.__moderation || {};
  return !!(m.enabled && !m.admin);
}

function _state() {
  return window.__state || { persons: [], relationships: [], tree: null };
}

function _isPendingId(id) {
  return typeof id === 'string' && id.startsWith('pending-');
}

function _token() {
  return (window.overlay && typeof window.overlay.token === 'function')
    ? window.overlay.token()
    : null;
}

// Submit a change to the moderation queue, record the optimistic overlay entry,
// toast the contributor, and refresh the view so they see their pending edit.
async function _queue(change) {
  const res = await api.submitChange({ ...change, client_token: _token() });
  if (res && res.status === 'noop') {
    if (window.overlay && typeof window.overlay.toast === 'function') {
      window.overlay.toast('No changes to save');
    }
    return { pending: false, noop: true };
  }
  if (window.overlay && res && res.id) {
    window.overlay.add({ id: res.id, change });
    window.overlay.toast('Submitted to admin for approval');
  }
  if (typeof window.refreshWithOverlay === 'function') window.refreshWithOverlay();
  return { pending: true, id: res && res.id, change };
}

async function createPersonWithParent(data, parentId) {
  if (_isPendingId(parentId)) {
    throw new Error('Wait for admin approval before adding children to this pending person.');
  }
  if (_isQueued()) {
    const payload = { ...data };
    if (parentId) payload.parent_id = parentId;
    return _queue({ op_type: 'create', entity: 'person', payload });
  }
  const person = await api.createPerson({ ...data, tree_id: _state().tree && _state().tree.id });
  let relationships = _state().relationships;
  if (parentId) {
    const rel = await api.createRelationship(parentId, person.id);
    relationships = [...relationships, rel];
  }
  const persons = [..._state().persons, person];
  return { persons, relationships };
}

// reparent: { changed: bool, to: parentId|null } — direct path only; locked when queued.
async function updatePerson(id, data, reparent) {
  if (_isPendingId(id)) {
    throw new Error('This person is waiting for admin approval and cannot be edited yet.');
  }
  if (_isQueued()) {
    if (reparent && reparent.changed) {
      throw new Error('Re-parenting requires an admin while moderation is enabled.');
    }
    return _queue({ op_type: 'update', entity: 'person', target_id: id, payload: { ...data } });
  }
  const person = await api.updatePerson(id, data);
  let relationships = _state().relationships;
  if (reparent && reparent.changed) {
    const oldRel = relationships.find((r) => r.child_id === id);
    if (oldRel) {
      await api.deleteRelationship(oldRel.id);
      relationships = relationships.filter((r) => r.id !== oldRel.id);
    }
    if (reparent.to) {
      const rel = await api.createRelationship(reparent.to, id);
      relationships = [...relationships, rel];
    }
  }
  const persons = _state().persons.map((p) => (p.id === id ? person : p));
  return { persons, relationships };
}

async function deletePerson(id) {
  if (_isPendingId(id)) {
    throw new Error('This person is waiting for admin approval and cannot be deleted yet.');
  }
  if (_isQueued()) {
    return _queue({ op_type: 'delete', entity: 'person', target_id: id });
  }
  await api.deletePerson(id);
  const persons = _state().persons.filter((p) => p.id !== id);
  const relationships = _state().relationships.filter(
    (r) => r.parent_id !== id && r.child_id !== id
  );
  return { persons, relationships };
}

async function updateTitle(field, value) {
  if (_isQueued()) {
    return _queue({ op_type: 'update', entity: 'tree', target_id: _state().tree && _state().tree.id, payload: { [field]: value } });
  }
  const { tree } = await api.patchTree({ [field]: value });
  return { tree };
}

window.mutate = { createPersonWithParent, updatePerson, deletePerson, updateTitle };
