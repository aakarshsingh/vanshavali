const express = require('express');
const router = express.Router({ mergeParams: true });
const { requireVillageAdmin } = require('../middleware/auth');
const { isVillageAdminUser, requireViewAccess } = require('../middleware/passcode');
const { getPasscodePolicy, updatePasscodePolicy } = require('../services/passcode');
const { withTransaction } = require('../services/mutations');
const { recordSettingsAudit } = require('../services/changelog');
const { serializeTree, SETTINGS_DIFF_ALLOWLIST } = require('../serializers/tree');
const {
  settingsUpdateSchema,
  passcodeUpdateSchema,
  validateBody,
} = require('../validation/schemas');

// GET /api/v/:slug/settings
router.get('/', requireViewAccess, async (req, res, next) => {
  try {
    const isAdmin = await isVillageAdminUser(req);
    const base = serializeTree(req.tree, { isAdmin });
    if (!isAdmin) {
      return res.json(base);
    }
    const policy = await getPasscodePolicy(req.tree.id);
    return res.json({
      ...base,
      passcode: {
        has_passcode: policy.hasPasscode,
        require_for_view: policy.requireForView,
        require_for_edit: policy.requireForEdit,
        passcode_version: policy.version,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/v/:slug/settings (village admin)
router.patch('/', requireVillageAdmin, validateBody(settingsUpdateSchema), async (req, res, next) => {
  const tree = req.tree;
  const body = req.validatedBody;
  const updates = {};
  for (const field of SETTINGS_DIFF_ALLOWLIST) {
    if (body[field] !== undefined) updates[field] = body[field];
  }
  const cols = Object.keys(updates);
  if (cols.length === 0) return res.status(400).json({ error: 'No settings to update' });

  try {
    const updatedRow = await withTransaction(async (client) => {
      if (updates.focal_person_id) {
        const exists = await client.query(
          'SELECT id FROM person WHERE id = $1 AND tree_id = $2',
          [updates.focal_person_id, tree.id]
        );
        if (!exists.rows[0]) {
          const err = new Error('Focal person not found in this village');
          err.status = 400;
          err.code = 'BAD_FOCAL';
          throw err;
        }
      }

      const beforeRes = await client.query('SELECT * FROM tree WHERE id = $1 FOR UPDATE', [tree.id]);
      const beforeRow = beforeRes.rows[0];
      if (!beforeRow) {
        const err = new Error('Village not found');
        err.status = 404;
        err.code = 'NOT_FOUND';
        throw err;
      }

      const sets = cols.map((c, idx) => `${c} = $${idx + 1}`).join(', ');
      const vals = cols.map((c) => updates[c]);
      vals.push(tree.id);
      const { rows } = await client.query(
        `UPDATE tree SET ${sets}, updated_at = now() WHERE id = $${vals.length} RETURNING *`,
        vals
      );
      const afterRow = rows[0];
      await recordSettingsAudit(client, {
        tree_id: tree.id,
        before_settings: beforeRow,
        after_settings: afterRow,
        resolved_by: req.admin.id,
      });
      return afterRow;
    });

    return res.json(serializeTree(updatedRow, { isAdmin: true }));
  } catch (err) {
    if (err.code === 'BAD_FOCAL') return res.status(400).json({ error: err.message });
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
    return next(err);
  }
});

// PUT /api/v/:slug/settings/passcode (village admin)
router.put('/passcode', requireVillageAdmin, validateBody(passcodeUpdateSchema), async (req, res, next) => {
  try {
    const passcode = await updatePasscodePolicy(req.tree.id, req.validatedBody);
    return res.json({ passcode });
  } catch (err) {
    if (err.code === 'PASSCODE_POLICY_ERROR') {
      return res.status(err.status || 400).json({ error: err.message });
    }
    return next(err);
  }
});

module.exports = router;
