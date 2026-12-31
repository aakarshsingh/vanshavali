const crypto = require('crypto');
const express = require('express');
const { z } = require('zod');
const router = express.Router();
const pool = require('../db/client');
const { hashPassword, verifyPasswordConstantTime } = require('../auth/credentials');
const {
  createSession,
  setSessionCookie,
  clearSessionCookie,
  getSessionCookieName,
  revokeSessionByToken,
  revokeAllUserSessions,
} = require('../services/sessions');
const { requireSuperAdmin } = require('../middleware/auth');
const { authLimiter } = require('../middleware/rate-limit');
const { withTransaction } = require('../services/mutations');
const { serializeTree, SETTINGS_DIFF_ALLOWLIST } = require('../serializers/tree');
const {
  uuidSchema,
  authLoginSchema,
  authBootstrapSchema,
  authCreateAdminSchema,
  villageCreateSchema,
  settingsUpdateSchema,
  validateBody,
} = require('../validation/schemas');

const adminPatchSchema = z.object({
  is_active: z.boolean().optional(),
  tree_ids: z.array(uuidSchema).max(50).optional(),
}).strict().refine((d) => d.is_active !== undefined || d.tree_ids !== undefined, {
  message: 'At least one field (is_active or tree_ids) is required',
});

function timingSafeStringMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

async function countSuperAdmins(db = pool) {
  const { rows } = await db.query(
    "SELECT COUNT(*) AS count FROM admin_user WHERE role = 'super_admin'"
  );
  return parseInt(rows[0].count, 10);
}

// GET /api/super/auth/status
router.get('/auth/status', async (req, res, next) => {
  try {
    const isSuper = Boolean(req.admin && req.admin.role === 'super_admin');
    const superCount = await countSuperAdmins();
    res.json({
      authed: isSuper,
      username: isSuper ? req.admin.username : null,
      role: req.admin ? req.admin.role : null,
      bootstrap_available: Boolean(process.env.BOOTSTRAP_TOKEN) && superCount === 0,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/super/auth/bootstrap (one-time token-gated super-admin creation)
router.post('/auth/bootstrap', authLimiter, validateBody(authBootstrapSchema), async (req, res, next) => {
  const expectedToken = process.env.BOOTSTRAP_TOKEN;
  if (!expectedToken || !timingSafeStringMatch(req.validatedBody.bootstrap_token, expectedToken)) {
    return res.status(403).json({ error: 'Invalid bootstrap token' });
  }
  const { username, password } = req.validatedBody;
  try {
    const created = await withTransaction(async (client) => {
      const existingSuper = await countSuperAdmins(client);
      if (existingSuper > 0) {
        const err = new Error('Super-admin already exists');
        err.status = 409;
        err.code = 'SUPER_EXISTS';
        throw err;
      }
      const passwordHash = await hashPassword(password);
      const { rows } = await client.query(
        `INSERT INTO admin_user (username, password_hash, role, is_active)
         VALUES ($1, $2, 'super_admin', TRUE)
         RETURNING id, username, role, is_active, created_at`,
        [username, passwordHash]
      );
      const user = rows[0];
      const { token } = await createSession(user.id, { db: client });
      return { user, token };
    });

    setSessionCookie(res, created.token);
    return res.status(201).json({
      id: created.user.id,
      username: created.user.username,
      role: created.user.role,
    });
  } catch (err) {
    if (err.code === 'SUPER_EXISTS') return res.status(409).json({ error: err.message });
    if (err.code === '23505') return res.status(409).json({ error: 'Username already exists' });
    return next(err);
  }
});

// POST /api/super/auth/login
router.post('/auth/login', authLimiter, validateBody(authLoginSchema), async (req, res, next) => {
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
      return res.status(403).json({ error: 'Super-admin access required' });
    }
    const { token } = await createSession(user.id);
    setSessionCookie(res, token);
    return res.json({ username: user.username, role: user.role });
  } catch (err) {
    return next(err);
  }
});

// POST /api/super/auth/logout
router.post('/auth/logout', async (req, res, next) => {
  try {
    const token = req.cookies && req.cookies[getSessionCookieName()];
    if (token) await revokeSessionByToken(token);
    clearSessionCookie(res);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/super/villages
router.get('/villages', requireSuperAdmin, async (req, res, next) => {
  try {
    const [treesRes, countsRes, passRes] = await Promise.all([
      pool.query('SELECT * FROM tree ORDER BY created_at DESC'),
      pool.query('SELECT tree_id, COUNT(*) AS person_count FROM person GROUP BY tree_id'),
      pool.query(
        'SELECT tree_id, (passcode_hash IS NOT NULL) AS has_passcode, require_for_view, require_for_edit FROM tree_passcode'
      ),
    ]);

    const counts = new Map(countsRes.rows.map((r) => [r.tree_id, parseInt(r.person_count, 10)]));
    const passMap = new Map(passRes.rows.map((r) => [r.tree_id, r]));

    const villages = treesRes.rows.map((t) => {
      const p = passMap.get(t.id);
      return {
        ...serializeTree(t, { isAdmin: true }),
        person_count: counts.get(t.id) || 0,
        has_passcode: Boolean(p && p.has_passcode),
        require_for_view: Boolean(p && p.require_for_view),
        require_for_edit: Boolean(p && p.require_for_edit),
      };
    });
    res.json({ villages });
  } catch (err) {
    next(err);
  }
});

// POST /api/super/villages
router.post('/villages', requireSuperAdmin, validateBody(villageCreateSchema), async (req, res, next) => {
  const {
    slug,
    title_en,
    title_hi = null,
    ancestor_strip_enabled = false,
    ancestor_era_caption = null,
    moderation_enabled = true,
  } = req.validatedBody;

  try {
    const village = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO tree
           (slug, title_en, title_hi, ancestor_strip_enabled, ancestor_era_caption, moderation_enabled)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [slug, title_en, title_hi, ancestor_strip_enabled, ancestor_era_caption, moderation_enabled]
      );
      const tree = rows[0];
      await client.query(
        'INSERT INTO tree_passcode (tree_id) VALUES ($1)',
        [tree.id]
      );
      return tree;
    });

    return res.status(201).json({ village: serializeTree(village, { isAdmin: true }) });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Village slug already exists' });
    return next(err);
  }
});

// PATCH /api/super/villages/:id
router.patch('/villages/:id', requireSuperAdmin, validateBody(settingsUpdateSchema), async (req, res, next) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) return res.status(400).json({ error: 'Invalid village id' });
  const treeId = idParsed.data;

  const updates = {};
  for (const field of SETTINGS_DIFF_ALLOWLIST) {
    if (req.validatedBody[field] !== undefined) updates[field] = req.validatedBody[field];
  }
  const cols = Object.keys(updates);
  if (cols.length === 0) return res.status(400).json({ error: 'No fields to update' });

  try {
    const sets = cols.map((c, idx) => `${c} = $${idx + 1}`).join(', ');
    const vals = cols.map((c) => updates[c]);
    vals.push(treeId);
    const { rows } = await pool.query(
      `UPDATE tree SET ${sets}, updated_at = now() WHERE id = $${vals.length} RETURNING *`,
      vals
    );
    if (!rows[0]) return res.status(404).json({ error: 'Village not found' });
    return res.json({ village: serializeTree(rows[0], { isAdmin: true }) });
  } catch (err) {
    return next(err);
  }
});

// GET /api/super/admins
router.get('/admins', requireSuperAdmin, async (req, res, next) => {
  try {
    const [usersRes, assignRes] = await Promise.all([
      pool.query('SELECT id, username, role, is_active, created_at FROM admin_user ORDER BY created_at DESC'),
      pool.query(
        `SELECT va.admin_user_id, va.tree_id, t.slug, t.title_en
           FROM village_admin va
           INNER JOIN tree t ON t.id = va.tree_id`
      ),
    ]);
    const map = new Map();
    for (const row of assignRes.rows) {
      if (!map.has(row.admin_user_id)) map.set(row.admin_user_id, []);
      map.get(row.admin_user_id).push({ tree_id: row.tree_id, slug: row.slug, title_en: row.title_en });
    }
    const admins = usersRes.rows.map((u) => ({
      id: u.id,
      username: u.username,
      role: u.role,
      is_active: u.is_active === true,
      created_at: u.created_at,
      villages: map.get(u.id) || [],
    }));
    res.json({ admins });
  } catch (err) {
    next(err);
  }
});

// POST /api/super/admins
router.post('/admins', requireSuperAdmin, validateBody(authCreateAdminSchema), async (req, res, next) => {
  const { username, password, role = 'village_admin', tree_ids = [] } = req.validatedBody;
  try {
    const created = await withTransaction(async (client) => {
      const passwordHash = await hashPassword(password);
      const { rows } = await client.query(
        `INSERT INTO admin_user (username, password_hash, role, is_active)
         VALUES ($1, $2, $3, TRUE)
         RETURNING id, username, role, is_active, created_at`,
        [username, passwordHash, role]
      );
      const admin = rows[0];
      const uniqueTreeIds = Array.from(new Set(tree_ids));
      for (const treeId of uniqueTreeIds) {
        const exists = await client.query('SELECT id FROM tree WHERE id = $1', [treeId]);
        if (!exists.rows[0]) {
          const err = new Error('Assigned village not found');
          err.status = 400;
          err.code = 'INVALID_VILLAGE';
          throw err;
        }
        await client.query(
          'INSERT INTO village_admin (tree_id, admin_user_id) VALUES ($1, $2)',
          [treeId, admin.id]
        );
      }
      return { ...admin, tree_ids: uniqueTreeIds };
    });
    return res.status(201).json({ admin: created });
  } catch (err) {
    if (err.code === 'INVALID_VILLAGE') return res.status(400).json({ error: err.message });
    if (err.code === '23505') return res.status(409).json({ error: 'Username already exists' });
    return next(err);
  }
});

// PATCH /api/super/admins/:id (enable/disable with immediate session revocation, or reassign villages)
router.patch('/admins/:id', requireSuperAdmin, validateBody(adminPatchSchema), async (req, res, next) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) return res.status(400).json({ error: 'Invalid admin id' });
  const adminId = idParsed.data;
  const { is_active, tree_ids } = req.validatedBody;

  if (adminId === req.admin.id && is_active === false) {
    return res.status(400).json({ error: 'Cannot disable your own active super-admin account' });
  }

  try {
    const updated = await withTransaction(async (client) => {
      const existingRes = await client.query(
        'SELECT id, username, role, is_active FROM admin_user WHERE id = $1',
        [adminId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        const err = new Error('Admin user not found');
        err.status = 404;
        err.code = 'NOT_FOUND';
        throw err;
      }

      let adminRow = existing;
      if (is_active !== undefined) {
        const { rows } = await client.query(
          'UPDATE admin_user SET is_active = $1 WHERE id = $2 RETURNING id, username, role, is_active',
          [is_active, adminId]
        );
        adminRow = rows[0];
        if (is_active === false) {
          await revokeAllUserSessions(adminId, { db: client });
        }
      }

      if (tree_ids !== undefined) {
        await client.query('DELETE FROM village_admin WHERE admin_user_id = $1', [adminId]);
        const uniqueTreeIds = Array.from(new Set(tree_ids));
        for (const treeId of uniqueTreeIds) {
          const exists = await client.query('SELECT id FROM tree WHERE id = $1', [treeId]);
          if (!exists.rows[0]) {
            const err = new Error('Assigned village not found');
            err.status = 400;
            err.code = 'INVALID_VILLAGE';
            throw err;
          }
          await client.query(
            'INSERT INTO village_admin (tree_id, admin_user_id) VALUES ($1, $2)',
            [treeId, adminId]
          );
        }
      }

      const assigned = await client.query(
        'SELECT tree_id FROM village_admin WHERE admin_user_id = $1',
        [adminId]
      );
      return {
        ...adminRow,
        is_active: adminRow.is_active === true,
        tree_ids: assigned.rows.map((r) => r.tree_id),
      };
    });

    return res.json({ admin: updated });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
    if (err.code === 'INVALID_VILLAGE') return res.status(400).json({ error: err.message });
    return next(err);
  }
});

// DELETE /api/super/admins/:id (village admins only; sessions and assignments go
// with the account, and history rows stay but no longer name who resolved them)
router.delete('/admins/:id', requireSuperAdmin, async (req, res, next) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) return res.status(400).json({ error: 'Invalid admin id' });
  try {
    const { rows } = await pool.query(
      "DELETE FROM admin_user WHERE id = $1 AND role = 'village_admin' RETURNING id",
      [idParsed.data]
    );
    if (rows[0]) return res.json({ deleted: rows[0].id });
    const existing = await pool.query('SELECT id FROM admin_user WHERE id = $1', [idParsed.data]);
    if (!existing.rows[0]) return res.status(404).json({ error: 'Admin user not found' });
    return res.status(400).json({ error: 'Only village admins can be deleted' });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
