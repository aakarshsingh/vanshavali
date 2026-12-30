const express = require('express');
const router = express.Router({ mergeParams: true });
const pool = require('../db/client');
const {
  applyChange,
  withTransaction,
  wouldCreateCycle,
} = require('../services/mutations');
const { recordPending, recordApplied } = require('../services/changelog');
const {
  isVillageAdminUser,
  requireEditAccess,
} = require('../middleware/passcode');
const { mutationLimiter, pendingQueueGuard } = require('../middleware/rate-limit');
const {
  uuidSchema,
  clientTokenSchema,
  relationshipCreateSchema,
  validateBody,
} = require('../validation/schemas');

function resolveClientToken(req, bodyToken) {
  const headerVal = req.get('x-client-token');
  if (headerVal !== undefined && headerVal !== '') {
    const parsed = clientTokenSchema.safeParse(headerVal);
    if (!parsed.success) return { error: 'Invalid X-Client-Token header' };
    return { token: parsed.data };
  }
  return { token: bodyToken || null };
}

// POST /api/v/:slug/relationships
router.post(
  '/',
  mutationLimiter,
  requireEditAccess,
  pendingQueueGuard(),
  validateBody(relationshipCreateSchema),
  async (req, res, next) => {
    const tree = req.tree;
    const { parent_id, child_id, client_token, submitter_note } = req.validatedBody;
    const tokenRes = resolveClientToken(req, client_token);
    if (tokenRes.error) return res.status(400).json({ error: tokenRes.error });

    const payload = { parent_id, child_id };
    try {
      const isAdmin = await isVillageAdminUser(req);
      if (tree.moderation_enabled === true && !isAdmin) {
        const [pRes, cRes] = await Promise.all([
          pool.query('SELECT id FROM person WHERE id = $1 AND tree_id = $2', [parent_id, tree.id]),
          pool.query('SELECT id FROM person WHERE id = $1 AND tree_id = $2', [child_id, tree.id]),
        ]);
        if (!pRes.rows[0] || !cRes.rows[0]) {
          return res.status(404).json({ error: 'Parent or child person not found' });
        }
        if (await wouldCreateCycle(pool, tree.id, parent_id, child_id)) {
          return res.status(400).json({ error: 'Relationship would create a cycle' });
        }
        const cr = await recordPending(null, {
          tree_id: tree.id,
          op_type: 'create',
          entity: 'relationship',
          payload,
          client_token: tokenRes.token,
          submitter_note,
        });
        return res.status(202).json({ status: 'pending', id: cr.id });
      }

      const result = await withTransaction(async (client) => {
        const r = await applyChange(client, {
          treeId: tree.id,
          op_type: 'create',
          entity: 'relationship',
          payload,
        });
        await recordApplied(client, {
          tree_id: tree.id,
          op_type: 'create',
          entity: 'relationship',
          target_id: r.after.relationship.id,
          payload,
          after_snapshot: r.after,
          resolved_by: isAdmin ? req.admin.id : null,
        });
        return r;
      });
      return res.status(201).json(result.after.relationship);
    } catch (err) {
      if (err.code === 'CYCLE_DETECTED') return res.status(400).json({ error: err.message });
      if (err.code === '23505') return res.status(409).json({ error: 'Relationship already exists' });
      if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
      return next(err);
    }
  }
);

// DELETE /api/v/:slug/relationships/:id
router.delete(
  '/:id',
  mutationLimiter,
  requireEditAccess,
  pendingQueueGuard(),
  async (req, res, next) => {
    const idParsed = uuidSchema.safeParse(req.params.id);
    if (!idParsed.success) return res.status(400).json({ error: 'Invalid relationship id' });
    const id = idParsed.data;
    const tree = req.tree;
    const tokenRes = resolveClientToken(req, req.body && req.body.client_token);
    if (tokenRes.error) return res.status(400).json({ error: tokenRes.error });

    try {
      const isAdmin = await isVillageAdminUser(req);
      if (tree.moderation_enabled === true && !isAdmin) {
        const exists = await pool.query(
          'SELECT id FROM relationship WHERE id = $1 AND tree_id = $2',
          [id, tree.id]
        );
        if (!exists.rows[0]) return res.status(404).json({ error: 'Relationship not found' });
        const cr = await recordPending(null, {
          tree_id: tree.id,
          op_type: 'delete',
          entity: 'relationship',
          target_id: id,
          client_token: tokenRes.token,
          submitter_note: req.body && typeof req.body.submitter_note === 'string'
            ? req.body.submitter_note.trim().slice(0, 500)
            : null,
        });
        return res.status(202).json({ status: 'pending', id: cr.id });
      }

      await withTransaction(async (client) => {
        const r = await applyChange(client, {
          treeId: tree.id,
          op_type: 'delete',
          entity: 'relationship',
          target_id: id,
        });
        await recordApplied(client, {
          tree_id: tree.id,
          op_type: 'delete',
          entity: 'relationship',
          target_id: id,
          before_snapshot: r.before,
          resolved_by: isAdmin ? req.admin.id : null,
        });
        return r;
      });
      return res.json({ deleted: id });
    } catch (err) {
      if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Relationship not found' });
      return next(err);
    }
  }
);

module.exports = router;
