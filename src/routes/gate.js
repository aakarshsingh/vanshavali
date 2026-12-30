const express = require('express');
const router = express.Router({ mergeParams: true });
const { passcodeLimiter } = require('../middleware/rate-limit');
const { loadGateState, PROTECTED_LABEL } = require('../middleware/passcode');
const {
  getPasscodePolicy,
  verifyVillagePasscode,
  signPasscodeCookie,
  setPasscodeCookie,
  clearPasscodeCookie,
} = require('../services/passcode');
const { passcodeUnlockSchema, validateBody } = require('../validation/schemas');

// GET /api/v/:slug/gate
// Never leaks village title or data when view-locked.
router.get('/gate', async (req, res, next) => {
  try {
    const state = await loadGateState(req);
    if (state.viewLocked) {
      return res.json({
        locked: 'view',
        label: PROTECTED_LABEL,
        require_for_view: true,
        require_for_edit: state.policy.requireForEdit,
        view_unlocked: false,
        edit_unlocked: false,
        is_admin: false,
      });
    }
    return res.json({
      locked: state.editLocked ? 'edit' : null,
      slug: req.tree.slug,
      title_en: req.tree.title_en,
      title_hi: req.tree.title_hi,
      require_for_view: state.policy.requireForView,
      require_for_edit: state.policy.requireForEdit,
      view_unlocked: true,
      edit_unlocked: !state.editLocked,
      is_admin: state.adminBypass,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/v/:slug/unlock
router.post('/unlock', passcodeLimiter, validateBody(passcodeUnlockSchema), async (req, res, next) => {
  try {
    const policy = await getPasscodePolicy(req.tree.id);
    const valid = await verifyVillagePasscode(req.validatedBody.passcode, policy);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid passcode' });
    }
    const token = signPasscodeCookie({ treeId: req.tree.id, version: policy.version });
    setPasscodeCookie(res, req.tree.slug, token);
    return res.json({
      unlocked: true,
      view_unlocked: true,
      edit_unlocked: true,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/v/:slug/lock
router.post('/lock', (req, res) => {
  clearPasscodeCookie(res, req.tree.slug);
  res.json({ ok: true });
});

module.exports = router;
