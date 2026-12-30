const pool = require('../db/client');
const { serializeTree, TREE_DIFF_ALLOWLIST } = require('../serializers/tree');
const { recordApplied } = require('./changelog');

// Active person columns in 001_initial.sql (dormant hide flags removed).
const PERSON_FIELDS = Object.freeze([
  'name_en', 'name_hi', 'birth_year', 'death_year',
  'spouse_en', 'spouse_hi', 'spouse_birth_year', 'spouse_death_year',
  'spouse_gender', 'gender', 'notes', 'deceased', 'spouse_deceased', 'sequence',
]);
const PERSON_CREATE_COLS = Object.freeze(['id', ...PERSON_FIELDS, 'x_pos', 'y_pos']);
const TREE_MUTABLE_FIELDS = TREE_DIFF_ALLOWLIST;
const INVERSE_OP = Object.freeze({ create: 'delete', delete: 'create', update: 'update' });

function makeError(code, status, message) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

const notFound = (entity, id) => makeError('NOT_FOUND', 404, `${entity}${id ? ' ' + id : ''} not found`);

async function fetchOne(client, sql, params) {
  const { rows } = await client.query(sql, params);
  return rows[0] || null;
}

function coercePersonValue(field, value) {
  if (value === '') return null;
  if (field === 'name_en' && typeof value === 'string') return value.trim();
  return value;
}

function changedKeys(current, payload) {
  const norm = (v) => (v === '' || v === null || v === undefined ? null : v);
  const out = {};
  for (const k of Object.keys(payload || {})) {
    const incoming = k === 'name_en' && typeof payload[k] === 'string' ? payload[k].trim() : payload[k];
    const a = norm(incoming);
    const b = norm(current[k]);
    if (a === null && b === null) continue;
    if (a === null || b === null || String(a) !== String(b)) out[k] = payload[k];
  }
  return out;
}

async function withTransaction(fn, db = pool) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore rollback failure */ }
    throw err;
  } finally {
    client.release();
  }
}

// Rejects self-loops and multi-hop cycles before inserting parent -> child.
// Real PostgreSQL uses a recursive CTE (UNION deduplicates visited nodes);
// pg-mem lacks WITH RECURSIVE, so it runs an equivalent visited-guarded walk.
async function wouldCreateCycle(client, treeId, parentId, childId) {
  if (!parentId || !childId) return false;
  if (parentId === childId) return true;

  if (client.isMockPool === true) {
    const { rows } = await client.query('SELECT parent_id, child_id FROM relationship WHERE tree_id = $1', [treeId]);
    const parentsOf = new Map();
    for (const row of rows) {
      if (!parentsOf.has(row.child_id)) parentsOf.set(row.child_id, []);
      parentsOf.get(row.child_id).push(row.parent_id);
    }
    const visited = new Set([parentId]);
    const stack = [parentId];
    while (stack.length > 0) {
      const curr = stack.pop();
      for (const nextParent of parentsOf.get(curr) || []) {
        if (nextParent === childId) return true;
        if (!visited.has(nextParent)) { visited.add(nextParent); stack.push(nextParent); }
      }
    }
    return false;
  }

  const { rows } = await client.query(
    `WITH RECURSIVE ancestors(id) AS (
       SELECT parent_id FROM relationship WHERE tree_id = $1 AND child_id = $2
       UNION
       SELECT r.parent_id FROM relationship r
       INNER JOIN ancestors a ON r.child_id = a.id
       WHERE r.tree_id = $1
     )
     SELECT EXISTS (SELECT 1 FROM ancestors WHERE id = $3) AS creates_cycle`,
    [treeId, parentId, childId]
  );
  return Boolean(rows[0] && rows[0].creates_cycle);
}

function requireTreeId(treeId) {
  if (!treeId) throw makeError('BAD_REQUEST', 400, 'tree_id is required');
  return treeId;
}

async function createPerson(client, treeId, payload) {
  const tid = requireTreeId(treeId);
  if (!payload.name_en || !String(payload.name_en).trim()) {
    throw makeError('BAD_REQUEST', 400, 'name_en is required');
  }
  if (payload.parent_id) {
    const parent = await fetchOne(client, 'SELECT id FROM person WHERE id = $1 AND tree_id = $2', [payload.parent_id, tid]);
    if (!parent) throw notFound('parent person', payload.parent_id);
    if (payload.id && await wouldCreateCycle(client, tid, payload.parent_id, payload.id)) {
      throw makeError('CYCLE_DETECTED', 400, 'Relationship would create a cycle');
    }
  }

  const cols = ['tree_id'];
  const vals = [tid];
  for (const f of PERSON_CREATE_COLS) {
    if (payload[f] !== undefined) { cols.push(f); vals.push(coercePersonValue(f, payload[f])); }
  }
  if (!cols.includes('gender')) { cols.push('gender'); vals.push('M'); }

  const placeholders = vals.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query(`INSERT INTO person (${cols.join(', ')}) VALUES (${placeholders}) RETURNING *`, vals);
  const person = rows[0];

  let relationship = null;
  if (payload.parent_id) {
    const relCols = ['tree_id', 'parent_id', 'child_id'];
    const relVals = [tid, payload.parent_id, person.id];
    if (payload.relationship_id) { relCols.unshift('id'); relVals.unshift(payload.relationship_id); }
    const relPh = relVals.map((_, i) => `$${i + 1}`).join(', ');
    relationship = (await client.query(`INSERT INTO relationship (${relCols.join(', ')}) VALUES (${relPh}) RETURNING *`, relVals)).rows[0];
  }
  return { before: null, after: { person, relationship } };
}

async function updatePerson(client, treeId, targetId, payload) {
  const tid = requireTreeId(treeId);
  const before = await fetchOne(client, 'SELECT * FROM person WHERE id = $1 AND tree_id = $2', [targetId, tid]);
  if (!before) throw notFound('person', targetId);

  const sets = [];
  const vals = [];
  let i = 1;
  for (const f of PERSON_FIELDS) {
    if (payload[f] !== undefined) { sets.push(`${f} = $${i++}`); vals.push(coercePersonValue(f, payload[f])); }
  }
  if (sets.length === 0) return { before, after: before };
  vals.push(targetId, tid);
  const { rows } = await client.query(
    `UPDATE person SET ${sets.join(', ')} WHERE id = $${i} AND tree_id = $${i + 1} RETURNING *`,
    vals
  );
  return { before, after: rows[0] };
}

async function deletePerson(client, treeId, targetId) {
  const tid = requireTreeId(treeId);
  const person = await fetchOne(client, 'SELECT * FROM person WHERE id = $1 AND tree_id = $2', [targetId, tid]);
  if (!person) throw notFound('person', targetId);
  const rels = await client.query(
    'SELECT * FROM relationship WHERE tree_id = $1 AND (parent_id = $2 OR child_id = $2)',
    [tid, targetId]
  );
  await client.query('DELETE FROM person WHERE id = $1 AND tree_id = $2', [targetId, tid]);
  return { before: { person, relationships: rels.rows }, after: null };
}

async function createRelationship(client, treeId, payload) {
  const tid = requireTreeId(treeId);
  const parent = await fetchOne(client, 'SELECT id FROM person WHERE id = $1 AND tree_id = $2', [payload.parent_id, tid]);
  if (!parent) throw notFound('parent person', payload.parent_id);
  const child = await fetchOne(client, 'SELECT id FROM person WHERE id = $1 AND tree_id = $2', [payload.child_id, tid]);
  if (!child) throw notFound('child person', payload.child_id);
  if (await wouldCreateCycle(client, tid, payload.parent_id, payload.child_id)) {
    throw makeError('CYCLE_DETECTED', 400, 'Relationship would create a cycle');
  }

  const cols = ['tree_id', 'parent_id', 'child_id'];
  const vals = [tid, payload.parent_id, payload.child_id];
  if (payload.id) { cols.unshift('id'); vals.unshift(payload.id); }
  const ph = vals.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query(`INSERT INTO relationship (${cols.join(', ')}) VALUES (${ph}) RETURNING *`, vals);
  return { before: null, after: { relationship: rows[0] } };
}

async function deleteRelationship(client, treeId, targetId) {
  const tid = requireTreeId(treeId);
  const rel = await fetchOne(client, 'SELECT * FROM relationship WHERE id = $1 AND tree_id = $2', [targetId, tid]);
  if (!rel) throw notFound('relationship', targetId);
  await client.query('DELETE FROM relationship WHERE id = $1 AND tree_id = $2', [targetId, tid]);
  return { before: { relationship: rel }, after: null };
}

async function updateTree(client, treeId, payload) {
  const tid = requireTreeId(treeId);
  const beforeRow = await fetchOne(client, 'SELECT * FROM tree WHERE id = $1', [tid]);
  if (!beforeRow) throw notFound('tree', tid);

  const sets = [];
  const vals = [];
  let i = 1;
  for (const field of TREE_MUTABLE_FIELDS) {
    if (payload[field] !== undefined) {
      sets.push(`${field} = $${i++}`);
      vals.push(payload[field] === '' ? null : payload[field]);
    }
  }
  if (sets.length === 0) {
    const clean = serializeTree(beforeRow, { isAdmin: true });
    return { before: clean, after: clean };
  }
  if (payload.focal_person_id) {
    const focal = await fetchOne(client, 'SELECT id FROM person WHERE id = $1 AND tree_id = $2', [payload.focal_person_id, tid]);
    if (!focal) throw makeError('BAD_REQUEST', 400, 'Focal person not found in this village');
  }
  sets.push('updated_at = now()');
  vals.push(tid);
  const { rows } = await client.query(`UPDATE tree SET ${sets.join(', ')} WHERE id = $${i} RETURNING *`, vals);
  return { before: serializeTree(beforeRow, { isAdmin: true }), after: serializeTree(rows[0], { isAdmin: true }) };
}

async function applyChange(client, { treeId, tree_id, op_type, entity, target_id, payload = {} }) {
  const tid = requireTreeId(treeId || tree_id || (payload && payload.tree_id));
  if (entity === 'person') {
    if (op_type === 'create') return createPerson(client, tid, payload);
    if (op_type === 'update') return updatePerson(client, tid, target_id, payload);
    if (op_type === 'delete') return deletePerson(client, tid, target_id);
  } else if (entity === 'relationship') {
    if (op_type === 'create') return createRelationship(client, tid, payload);
    if (op_type === 'delete') return deleteRelationship(client, tid, target_id);
  } else if (entity === 'tree' && op_type === 'update') {
    return updateTree(client, tid, payload);
  }
  throw makeError('BAD_REQUEST', 400, `Unsupported change: ${entity}/${op_type}`);
}

function computeFieldInverseDiff(before, after, allowedFields) {
  const inverse = {};
  const prev = before || {};
  const next = after || {};
  for (const field of allowedFields) {
    if (prev[field] !== next[field]) inverse[field] = prev[field] === undefined ? null : prev[field];
  }
  return inverse;
}

async function approveChangeRequest(client, { treeId, changeId, adminId, editedPayload }) {
  const tid = requireTreeId(treeId);
  const cr = await fetchOne(client, 'SELECT * FROM change_request WHERE id = $1 AND tree_id = $2 FOR UPDATE', [changeId, tid]);
  if (!cr) throw notFound('change', changeId);
  if (cr.status !== 'pending') throw makeError('CONFLICT', 409, 'Change request is not pending');

  const payload = editedPayload !== undefined ? editedPayload : (cr.payload || {});
  const result = await applyChange(client, { treeId: tid, op_type: cr.op_type, entity: cr.entity, target_id: cr.target_id, payload });

  const created = cr.op_type === 'create' ? (result.after[cr.entity] || {}).id : null;
  await client.query(
    `UPDATE change_request
        SET status = 'applied', payload = $1, before_snapshot = $2, after_snapshot = $3,
            resolved_by = $4, resolved_at = now(), target_id = $7
      WHERE id = $5 AND tree_id = $6`,
    [JSON.stringify(payload ?? null), JSON.stringify(result.before ?? null), JSON.stringify(result.after ?? null), adminId || null, changeId, tid, created || cr.target_id]
  );
  return { id: changeId, status: 'applied', before: result.before, after: result.after };
}

async function restoreRelationshipIfSafe(client, treeId, rel) {
  const parent = await fetchOne(client, 'SELECT id FROM person WHERE id = $1 AND tree_id = $2', [rel.parent_id, treeId]);
  const child = await fetchOne(client, 'SELECT id FROM person WHERE id = $1 AND tree_id = $2', [rel.child_id, treeId]);
  if (!parent || !child) return { restored: false, reason: 'missing_endpoint' };
  if (await wouldCreateCycle(client, treeId, rel.parent_id, rel.child_id)) return { restored: false, reason: 'cycle' };
  const existing = await fetchOne(
    client,
    'SELECT id FROM relationship WHERE tree_id = $1 AND parent_id = $2 AND child_id = $3',
    [treeId, rel.parent_id, rel.child_id]
  );
  if (existing) return { restored: false, reason: 'already_exists' };
  const res = await createRelationship(client, treeId, { id: rel.id, parent_id: rel.parent_id, child_id: rel.child_id });
  return { restored: true, relationship: res.after.relationship };
}

async function revertChangeRequest(client, { treeId, changeId, adminId }) {
  const tid = requireTreeId(treeId);
  const cr = await fetchOne(client, 'SELECT * FROM change_request WHERE id = $1 AND tree_id = $2 FOR UPDATE', [changeId, tid]);
  if (!cr) throw notFound('change', changeId);
  if (cr.status !== 'applied') throw makeError('CONFLICT', 409, 'Only applied changes can be reverted');

  const before = cr.before_snapshot || {};
  const after = cr.after_snapshot || {};
  const skippedRelationships = [];
  let auditBefore = after;
  let auditAfter = before;

  if (cr.op_type === 'create') {
    const target = cr.entity === 'person' ? (after.person && after.person.id) : (after.relationship && after.relationship.id);
    if (target) {
      const r = await applyChange(client, { treeId: tid, op_type: 'delete', entity: cr.entity, target_id: target });
      auditBefore = r.before;
      auditAfter = null;
    }
  } else if (cr.op_type === 'update') {
    const allowed = cr.entity === 'tree' ? TREE_MUTABLE_FIELDS : PERSON_FIELDS;
    const inversePayload = computeFieldInverseDiff(before, after, allowed);
    const r = await applyChange(client, { treeId: tid, op_type: 'update', entity: cr.entity, target_id: cr.target_id, payload: inversePayload });
    auditBefore = r.before;
    auditAfter = r.after;
  } else if (cr.op_type === 'delete') {
    if (cr.entity === 'person' && before.person) {
      const restored = await applyChange(client, { treeId: tid, op_type: 'create', entity: 'person', payload: { ...before.person, parent_id: undefined } });
      const restoredRels = [];
      for (const rel of before.relationships || []) {
        const outcome = await restoreRelationshipIfSafe(client, tid, rel);
        if (outcome.restored) restoredRels.push(outcome.relationship);
        else skippedRelationships.push({ id: rel.id, reason: outcome.reason });
      }
      auditBefore = null;
      auditAfter = { person: restored.after.person, relationships: restoredRels };
    } else if (cr.entity === 'relationship' && before.relationship) {
      const outcome = await restoreRelationshipIfSafe(client, tid, before.relationship);
      if (!outcome.restored) skippedRelationships.push({ id: before.relationship.id, reason: outcome.reason });
      auditBefore = null;
      auditAfter = outcome.restored ? { relationship: outcome.relationship } : null;
    }
  }

  await client.query(`UPDATE change_request SET status = 'reverted', resolved_by = $1, resolved_at = now() WHERE id = $2 AND tree_id = $3`, [adminId || null, changeId, tid]);
  await recordApplied(client, {
    tree_id: tid,
    op_type: INVERSE_OP[cr.op_type] || 'update',
    entity: cr.entity,
    target_id: cr.target_id,
    payload: { reverted_change_id: changeId },
    before_snapshot: auditBefore,
    after_snapshot: auditAfter,
    resolved_by: adminId || null,
  });
  return { id: changeId, status: 'reverted', skippedRelationships };
}

module.exports = {
  applyChange,
  withTransaction,
  changedKeys,
  wouldCreateCycle,
  computeFieldInverseDiff,
  approveChangeRequest,
  revertChangeRequest,
  PERSON_FIELDS,
  TREE_MUTABLE_FIELDS,
};
