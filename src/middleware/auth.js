const pool = require('../db/client');
const { lookupSession, getSessionCookieName } = require('../services/sessions');

// Reads the opaque session cookie and attaches `req.admin = { id, username, role, sessionId }`
// when backed by an active, non-revoked admin_session row. Never touches the DB when no
// session cookie is present.
function createAttachAdmin(db = pool, env = process.env) {
  return async function attachAdmin(req, res, next) {
    req.admin = null;
    const cookieName = getSessionCookieName(env);
    const token = req.cookies && req.cookies[cookieName];
    if (!token) return next();
    try {
      const session = await lookupSession(token, { db, env });
      if (session) {
        req.admin = {
          id: session.id,
          username: session.username,
          role: session.role,
          sessionId: session.sessionId,
        };
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

const attachAdmin = createAttachAdmin(pool);

function requireAdmin(req, res, next) {
  if (!req.admin) {
    return res.status(401).json({ error: 'Admin authentication required' });
  }
  return next();
}

function requireSuperAdmin(req, res, next) {
  if (!req.admin) {
    return res.status(401).json({ error: 'Admin authentication required' });
  }
  if (req.admin.role !== 'super_admin') {
    return res.status(403).json({ error: 'Super-admin access required' });
  }
  return next();
}

function createRequireVillageAdmin(db = pool) {
  return async function requireVillageAdmin(req, res, next) {
    if (!req.admin) {
      return res.status(401).json({ error: 'Admin authentication required' });
    }
    if (req.admin.role === 'super_admin') {
      return next();
    }
    const treeId = req.tree && req.tree.id;
    if (!treeId) {
      return res.status(403).json({ error: 'Village context required' });
    }
    try {
      const { rows } = await db.query(
        'SELECT 1 FROM village_admin WHERE tree_id = $1 AND admin_user_id = $2',
        [treeId, req.admin.id]
      );
      if (!rows[0]) {
        return res.status(403).json({ error: 'Village admin access required' });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

const requireVillageAdmin = createRequireVillageAdmin(pool);

module.exports = {
  createAttachAdmin,
  attachAdmin,
  requireAdmin,
  requireSuperAdmin,
  createRequireVillageAdmin,
  requireVillageAdmin,
};
