const express = require('express');
const router = express.Router({ mergeParams: true });
const pool = require('../db/client');
const { requireVillageAdmin } = require('../middleware/auth');
const { applyChange, withTransaction } = require('../services/mutations');
const { recordLineageAudit } = require('../services/changelog');
const { lineagePutSchema, validateBody } = require('../validation/schemas');

const ANCESTOR_FIELDS = ['name_en', 'name_hi', 'birth_year', 'death_year', 'deceased'];

function badRequest(msg) {
  const err = new Error(msg);
  err.code = 'BAD_REQUEST';
  err.status = 400;
  return err;
}

// Walk the single-child chain from root until reaching the focal person (by ID
// or case-insensitive name substring) or a branch point. Guarded with `visited`
// so a corrupted cycle can never hang the request.
function walkChain(persons, relationships, focal) {
  const childrenOf = {};
  const byId = {};
  for (const p of persons) {
    childrenOf[p.id] = [];
    byId[p.id] = p;
  }
  for (const r of relationships) {
    if (childrenOf[r.parent_id] !== undefined) {
      childrenOf[r.parent_id].push(r.child_id);
    }
  }
  const hasParent = new Set(relationships.map((r) => r.child_id));
  const roots = persons.filter((p) => !hasParent.has(p.id)).map((p) => p.id);
  const root = roots.length > 0 ? roots[0] : (persons[0] && persons[0].id) || null;

  const focalPersonId = focal && typeof focal === 'object' ? (focal.focalPersonId || null) : null;
  const focalNameEn = typeof focal === 'string'
    ? focal
    : (focal && typeof focal === 'object' ? (focal.focalNameEn || '') : '');
  const target = focalNameEn.toLowerCase();

  // When an explicit focal_person_id exists in the graph, walk upward along
  // its single-child ancestor chain directly so unrelated roots cannot mask it.
  if (focalPersonId && byId[focalPersonId]) {
    return walkUpFromFocal(byId, childrenOf, relationships, focalPersonId);
  }

  const chain = [];
  const visited = new Set();
  let current = root;
  let focalId = null;

  while (current && !visited.has(current)) {
    visited.add(current);
    const p = byId[current];
    if (!p) break;
    if (target && (p.name_en || '').toLowerCase().includes(target)) {
      focalId = current;
      break;
    }
    const ch = childrenOf[current] || [];
    if (ch.length !== 1) {
      focalId = current;
      break;
    }
    chain.push(current);
    current = ch[0];
  }

  if (!focalId) focalId = current || root;
  return { chain, focalId, byId };
}

function walkUpFromFocal(byId, childrenOf, relationships, focalPersonId) {
  const parentOf = new Map();
  for (const r of relationships) {
    if (!parentOf.has(r.child_id)) parentOf.set(r.child_id, r.parent_id);
  }
  const chain = [];
  const visited = new Set([focalPersonId]);
  let curr = parentOf.get(focalPersonId);
  while (curr && byId[curr] && !visited.has(curr)) {
    visited.add(curr);
    if ((childrenOf[curr] || []).length !== 1) break;
    chain.unshift(curr);
    curr = parentOf.get(curr);
  }
  return { chain, focalId: focalPersonId, byId };
}

async function loadGraph(conn, treeId) {
  const [personsRes, relRes] = await Promise.all([
    conn.query('SELECT * FROM person WHERE tree_id = $1', [treeId]),
    conn.query('SELECT * FROM relationship WHERE tree_id = $1', [treeId]),
  ]);
  return { treeId, persons: personsRes.rows, relationships: relRes.rows };
}

function pickFields(ancestor) {
  const out = {};
  for (const f of ANCESTOR_FIELDS) {
    if (ancestor[f] !== undefined) out[f] = ancestor[f];
  }
  return out;
}

// Reconcile the ancestor chain to `inputAncestors` (root -> youngest) inside a
// transaction, serialized per village with `pg_advisory_xact_lock` on real Postgres.
async function reconcileLineage(client, treeId, inputAncestors, { focalPersonId = null, adminId = null } = {}) {
  if (client.isMockPool !== true) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [treeId]);
  }

  const { persons, relationships } = await loadGraph(client, treeId);
  const { chain: currentChain, focalId, byId } = walkChain(persons, relationships, { focalPersonId });
  if (!focalId) throw badRequest('No focal person to anchor the lineage');

  const currentChainSet = new Set(currentChain);
  const seenIds = new Set();
  for (const a of inputAncestors) {
    if (!a.id) continue;
    if (seenIds.has(a.id)) {
      throw badRequest('Duplicate ancestor id in lineage');
    }
    seenIds.add(a.id);
    if (!currentChainSet.has(a.id)) {
      throw badRequest('Ancestor id is not part of the current lineage chain');
    }
  }

  const beforeChain = currentChain.map((id) => byId[id]);

  // 1. Update existing chain ancestors or create new ones.
  const desiredIds = [];
  for (const a of inputAncestors) {
    const fields = pickFields(a);
    if (a.id) {
      await applyChange(client, {
        treeId,
        op_type: 'update',
        entity: 'person',
        target_id: a.id,
        payload: fields,
      });
      desiredIds.push(a.id);
    } else {
      const r = await applyChange(client, {
        treeId,
        op_type: 'create',
        entity: 'person',
        payload: fields,
      });
      desiredIds.push(r.after.person.id);
    }
  }

  // 2. Delete dropped chain ancestors.
  const desiredSet = new Set(desiredIds);
  for (const id of currentChain) {
    if (!desiredSet.has(id)) {
      await applyChange(client, {
        treeId,
        op_type: 'delete',
        entity: 'person',
        target_id: id,
      });
    }
  }

  // 3. Clear incoming edges for surviving lineage nodes + focal within this village.
  const scope = new Set([...desiredIds, focalId]);
  const fresh = (await client.query(
    'SELECT id, child_id FROM relationship WHERE tree_id = $1',
    [treeId]
  )).rows;
  for (const r of fresh) {
    if (scope.has(r.child_id)) {
      await client.query('DELETE FROM relationship WHERE id = $1 AND tree_id = $2', [r.id, treeId]);
    }
  }

  // 4. Re-link ancestor[0] -> ancestor[1] -> ... -> focalId.
  const order = [...desiredIds, focalId];
  for (let i = 0; i < order.length - 1; i++) {
    await client.query(
      'INSERT INTO relationship (tree_id, parent_id, child_id) VALUES ($1, $2, $3)',
      [treeId, order[i], order[i + 1]]
    );
  }

  const afterGraph = await loadGraph(client, treeId);
  const afterWalk = walkChain(afterGraph.persons, afterGraph.relationships, { focalPersonId: focalId });
  const afterChain = afterWalk.chain.map((id) => afterWalk.byId[id]);

  await recordLineageAudit(client, {
    tree_id: treeId,
    before_chain: beforeChain,
    after_chain: afterChain,
    resolved_by: adminId,
  });

  return { focalId, ancestorIds: desiredIds };
}

// GET /api/v/:slug/lineage
router.get('/', requireVillageAdmin, async (req, res, next) => {
  try {
    const { persons, relationships } = await loadGraph(pool, req.tree.id);
    const { chain, focalId, byId } = walkChain(persons, relationships, {
      focalPersonId: req.tree.focal_person_id,
    });
    const ancestors = chain.map((id) => byId[id]);
    const focal = focalId ? byId[focalId] : null;
    return res.json({
      ancestors,
      focal: focal ? { id: focal.id, name_en: focal.name_en, name_hi: focal.name_hi } : null,
    });
  } catch (err) {
    if (err.code === 'BAD_REQUEST') return res.status(400).json({ error: err.message });
    return next(err);
  }
});

// PUT /api/v/:slug/lineage
router.put('/', requireVillageAdmin, validateBody(lineagePutSchema), async (req, res, next) => {
  try {
    await withTransaction((client) =>
      reconcileLineage(client, req.tree.id, req.validatedBody.ancestors, {
        focalPersonId: req.tree.focal_person_id,
        adminId: req.admin.id,
      })
    );
    const { persons, relationships } = await loadGraph(pool, req.tree.id);
    const { chain, focalId, byId } = walkChain(persons, relationships, {
      focalPersonId: req.tree.focal_person_id,
    });
    const focal = focalId ? byId[focalId] : null;
    return res.json({
      ancestors: chain.map((id) => byId[id]),
      focal: focal ? { id: focal.id, name_en: focal.name_en, name_hi: focal.name_hi } : null,
    });
  } catch (err) {
    if (err.code === 'BAD_REQUEST') return res.status(400).json({ error: err.message });
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
    return next(err);
  }
});

module.exports = router;
module.exports.walkChain = walkChain;
module.exports.reconcileLineage = reconcileLineage;
