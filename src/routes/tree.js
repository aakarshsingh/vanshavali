const express = require('express');
const router = express.Router({ mergeParams: true });
const pool = require('../db/client');
const { applyChange, withTransaction } = require('../services/mutations');
const { recordPending, recordApplied } = require('../services/changelog');
const { serializeTree } = require('../serializers/tree');
const { serializePersons } = require('../serializers/person');
const {
  isVillageAdminUser,
  requireViewAccess,
  requireEditAccess,
} = require('../middleware/passcode');
const { mutationLimiter, pendingQueueGuard } = require('../middleware/rate-limit');
const {
  treeUpdateSchema,
  clientTokenSchema,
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

// GET /api/v/:slug/tree
router.get('/', requireViewAccess, async (req, res, next) => {
  const tree = req.tree;
  try {
    const [personsRes, relRes, isAdmin] = await Promise.all([
      pool.query('SELECT * FROM person WHERE tree_id = $1', [tree.id]),
      pool.query('SELECT * FROM relationship WHERE tree_id = $1', [tree.id]),
      isVillageAdminUser(req),
    ]);
    const persons = serializePersons(personsRes.rows, {
      isAdmin,
      showYearsDeceased: tree.show_years_deceased === true,
      showBirthYearLiving: tree.show_birth_year_living === true,
    });
    res.json({
      tree: serializeTree(tree, { isAdmin }),
      persons,
      relationships: relRes.rows,
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/v/:slug/tree
router.patch(
  '/',
  mutationLimiter,
  requireEditAccess,
  pendingQueueGuard(),
  validateBody(treeUpdateSchema),
  async (req, res, next) => {
    const tree = req.tree;
    const body = req.validatedBody;
    const tokenRes = resolveClientToken(req, body.client_token);
    if (tokenRes.error) return res.status(400).json({ error: tokenRes.error });

    try {
      const isAdmin = await isVillageAdminUser(req);
      const allowedFields = isAdmin
        ? ['title_en', 'title_hi', 'focal_person_id', 'ancestor_strip_enabled', 'ancestor_era_caption']
        : ['title_en', 'title_hi'];
      const payload = {};
      for (const field of allowedFields) {
        if (body[field] !== undefined) payload[field] = body[field];
      }
      if (Object.keys(payload).length === 0) {
        return res.status(400).json({ error: 'No fields to update' });
      }

      if (tree.moderation_enabled === true && !isAdmin) {
        const cr = await recordPending(null, {
          tree_id: tree.id,
          op_type: 'update',
          entity: 'tree',
          target_id: tree.id,
          payload,
          client_token: tokenRes.token,
          submitter_note: body.submitter_note,
        });
        return res.status(202).json({ status: 'pending', id: cr.id });
      }

      const result = await withTransaction(async (client) => {
        if (payload.focal_person_id) {
          const exists = await client.query(
            'SELECT id FROM person WHERE id = $1 AND tree_id = $2',
            [payload.focal_person_id, tree.id]
          );
          if (!exists.rows[0]) {
            const err = new Error('Focal person not found in this village');
            err.status = 400;
            err.code = 'BAD_FOCAL';
            throw err;
          }
        }
        const r = await applyChange(client, {
          treeId: tree.id,
          op_type: 'update',
          entity: 'tree',
          target_id: tree.id,
          payload,
        });
        await recordApplied(client, {
          tree_id: tree.id,
          op_type: 'update',
          entity: 'tree',
          target_id: tree.id,
          payload,
          before_snapshot: r.before,
          after_snapshot: r.after,
          resolved_by: isAdmin ? req.admin.id : null,
        });
        return r;
      });
      return res.json({ tree: serializeTree(result.after, { isAdmin }) });
    } catch (err) {
      if (err.code === 'BAD_FOCAL') return res.status(400).json({ error: err.message });
      if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Village not found' });
      return next(err);
    }
  }
);

module.exports = router;
