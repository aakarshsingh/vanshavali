const pool = require('../db/client');
const {
  getPasscodeCookieName,
  getPasscodePolicy,
  verifyPasscodeCookie,
} = require('../services/passcode');

const PROTECTED_LABEL = 'Protected Vanshavali';

async function isVillageAdminUser(req, db = pool) {
  if (!req.admin) return false;
  if (req.admin.role === 'super_admin') return true;
  const treeId = req.tree && req.tree.id;
  if (!treeId) return false;
  if (req._villageAdminFor === treeId && typeof req._isVillageAdmin === 'boolean') {
    return req._isVillageAdmin;
  }
  const { rows } = await db.query(
    'SELECT 1 FROM village_admin WHERE tree_id = $1 AND admin_user_id = $2',
    [treeId, req.admin.id]
  );
  const allowed = Boolean(rows[0]);
  req._villageAdminFor = treeId;
  req._isVillageAdmin = allowed;
  return allowed;
}

async function loadGateState(req, { db = pool, env = process.env } = {}) {
  const tree = req.tree;
  if (!tree) {
    throw new Error('resolveVillage must run before passcode gate middleware');
  }
  if (req._gateState && req._gateState.treeId === tree.id) {
    return req._gateState;
  }

  const [policy, adminBypass] = await Promise.all([
    getPasscodePolicy(tree.id, { db }),
    isVillageAdminUser(req, db),
  ]);

  const rawCookie = req.cookies && req.cookies[getPasscodeCookieName(tree.slug)];
  const cookieValid = policy.hasPasscode
    ? verifyPasscodeCookie(rawCookie, { treeId: tree.id, version: policy.version }, env)
    : false;

  const unlocked = adminBypass || cookieValid;
  const viewLocked = policy.requireForView && policy.hasPasscode && !unlocked;
  const editLocked = policy.requireForEdit && policy.hasPasscode && !unlocked;

  const state = {
    treeId: tree.id,
    policy,
    adminBypass,
    cookieValid,
    unlocked,
    viewLocked,
    editLocked,
  };
  req._gateState = state;
  return state;
}

function createRequireViewAccess(db = pool, env = process.env) {
  return async function requireViewAccess(req, res, next) {
    try {
      const state = await loadGateState(req, { db, env });
      if (state.viewLocked) {
        return res.status(401).json({
          error: 'Passcode required to view this Vanshavali',
          locked: 'view',
          label: PROTECTED_LABEL,
        });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

function createRequireEditAccess(db = pool, env = process.env) {
  return async function requireEditAccess(req, res, next) {
    try {
      const state = await loadGateState(req, { db, env });
      if (state.viewLocked) {
        return res.status(401).json({
          error: 'Passcode required to view this Vanshavali',
          locked: 'view',
          label: PROTECTED_LABEL,
        });
      }
      if (state.editLocked) {
        return res.status(401).json({
          error: 'Passcode required to edit this Vanshavali',
          locked: 'edit',
        });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

const requireViewAccess = createRequireViewAccess(pool);
const requireEditAccess = createRequireEditAccess(pool);

module.exports = {
  PROTECTED_LABEL,
  isVillageAdminUser,
  loadGateState,
  createRequireViewAccess,
  createRequireEditAccess,
  requireViewAccess,
  requireEditAccess,
};
