const express = require('express');
const router = express.Router({ mergeParams: true });
const pool = require('../db/client');
const { verifyPasswordConstantTime } = require('../auth/credentials');
const {
  createSession,
  setSessionCookie,
  clearSessionCookie,
  getSessionCookieName,
  revokeSessionByToken,
} = require('../services/sessions');
const { requireVillageAdmin } = require('../middleware/auth');
const { isVillageAdminUser } = require('../middleware/passcode');
const { authLimiter } = require('../middleware/rate-limit');
const { authLoginSchema, validateBody } = require('../validation/schemas');

// GET /api/v/:slug/auth/status — always returns 200 (zero 401 console noise)
router.get('/status', async (req, res, next) => {
  try {
    const isVillageAdmin = await isVillageAdminUser(req);
    res.json({
      authed: Boolean(req.admin),
      is_village_admin: isVillageAdmin,
      username: isVillageAdmin && req.admin ? req.admin.username : null,
      role: isVillageAdmin && req.admin ? req.admin.role : null,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v/:slug/auth/login
router.post('/login', authLimiter, validateBody(authLoginSchema), async (req, res, next) => {
  const { username, password } = req.validatedBody;
  try {
    const { rows } = await pool.query(
      'SELECT id, username, password_hash, role, is_active FROM admin_user WHERE username = $1',
      [username]
    );
    const user = rows[0] || null;
    const valid = await verifyPasswordConstantTime(password, user ? user.password_hash : null);
    if (!user || !user.is_active || !valid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    if (user.role !== 'super_admin') {
      const membership = await pool.query(
        'SELECT 1 FROM village_admin WHERE tree_id = $1 AND admin_user_id = $2',
        [req.tree.id, user.id]
      );
      if (!membership.rows[0]) {
        return res.status(403).json({ error: 'Village admin access required' });
      }
    }

    const { token } = await createSession(user.id);
    setSessionCookie(res, token);
    return res.json({ username: user.username, role: user.role });
  } catch (err) {
    return next(err);
  }
});

// POST /api/v/:slug/auth/logout
router.post('/logout', async (req, res, next) => {
  try {
    const token = req.cookies && req.cookies[getSessionCookieName()];
    if (token) await revokeSessionByToken(token);
    clearSessionCookie(res);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/v/:slug/auth/me
router.get('/me', requireVillageAdmin, (req, res) => {
  res.json({
    id: req.admin.id,
    username: req.admin.username,
    role: req.admin.role,
  });
});

module.exports = router;
