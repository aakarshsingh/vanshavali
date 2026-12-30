const crypto = require('crypto');
const pool = require('../db/client');
const {
  getSessionSecret,
  hashPassword,
  verifyPasswordConstantTime,
} = require('../auth/credentials');
const { withTransaction } = require('./mutations');

const GATE_COOKIE_TTL_SECONDS = 60 * 24 * 60 * 60;
const GATE_COOKIE_TTL_MS = GATE_COOKIE_TTL_SECONDS * 1000;

function getGateCookieName(slug) {
  return `vanshavali_vp_${slug}`;
}

function getGateClearOptions(slug, env = process.env) {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: env.NODE_ENV === 'production',
    path: `/api/v/${slug}`,
  };
}

function getGateCookieOptions(slug, env = process.env, ttlMs = GATE_COOKIE_TTL_MS) {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: env.NODE_ENV === 'production',
    path: `/api/v/${slug}`,
    maxAge: ttlMs,
  };
}

function setGateCookie(res, slug, token, env = process.env) {
  res.cookie(getGateCookieName(slug), token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: env.NODE_ENV === 'production',
    path: `/api/v/${slug}`,
    maxAge: GATE_COOKIE_TTL_MS,
  });
}

function clearGateCookie(res, slug, env = process.env) {
  res.clearCookie(getGateCookieName(slug), {
    httpOnly: true,
    sameSite: 'strict',
    secure: env.NODE_ENV === 'production',
    path: `/api/v/${slug}`,
  });
}

function hmacSign(input, env = process.env) {
  return crypto.createHmac('sha256', getSessionSecret(env)).update(input).digest('base64url');
}

function signGateToken({ treeId, version }, env = process.env, ttlSeconds = GATE_COOKIE_TTL_SECONDS) {
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({
    tid: String(treeId),
    v: Number(version),
    exp: now + Number(ttlSeconds),
  })).toString('base64url');
  const sig = hmacSign(`vp1.${body}`, env);
  return `vp1.${body}.${sig}`;
}

function verifyGateToken(rawToken, { treeId, version }, env = process.env) {
  if (!rawToken || typeof rawToken !== 'string') return false;
  const parts = rawToken.split('.');
  if (parts.length !== 3 || parts[0] !== 'vp1') return false;
  const [, body, sig] = parts;
  try {
    const expected = Buffer.from(hmacSign(`vp1.${body}`, env), 'utf8');
    const actual = Buffer.from(sig, 'utf8');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return false;
    }
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!decoded || typeof decoded !== 'object') return false;
    if (decoded.tid !== treeId) return false;
    if (decoded.v !== version) return false;
    if (typeof decoded.exp !== 'number' || decoded.exp <= Math.floor(Date.now() / 1000)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function loadGatePolicy(treeId, { db = pool } = {}) {
  const { rows } = await db.query(
    `SELECT tree_id, passcode_hash, require_for_view, require_for_edit, passcode_version, updated_at
       FROM tree_passcode
      WHERE tree_id = $1`,
    [treeId]
  );
  const row = rows[0] || null;
  return {
    treeId,
    hasPasscode: Boolean(row && row.passcode_hash),
    passcodeHash: row ? row.passcode_hash : null,
    requireForView: Boolean(row && row.require_for_view),
    requireForEdit: Boolean(row && row.require_for_edit),
    version: row ? Number(row.passcode_version) || 1 : 1,
  };
}

async function verifyVillagePasscode(plain, policy) {
  const hash = policy && policy.passcodeHash ? policy.passcodeHash : null;
  const matched = await verifyPasswordConstantTime(plain, hash);
  return Boolean(policy && policy.hasPasscode && matched);
}

function makePolicyError(status, message) {
  const err = new Error(message);
  err.status = status;
  err.code = 'PASSCODE_POLICY_ERROR';
  return err;
}

async function updatePasscodePolicy(
  treeId,
  { passcode, clear_passcode, require_for_view, require_for_edit },
  { db = pool } = {}
) {
  return withTransaction(async (client) => {
    const existingRes = await client.query(
      `SELECT tree_id, passcode_hash, require_for_view, require_for_edit, passcode_version
         FROM tree_passcode
        WHERE tree_id = $1
          FOR UPDATE`,
      [treeId]
    );
    const existing = existingRes.rows[0] || null;
    let nextHash = existing ? existing.passcode_hash : null;
    let nextView = existing ? existing.require_for_view === true : false;
    let nextEdit = existing ? existing.require_for_edit === true : false;
    let nextVersion = existing ? Number(existing.passcode_version) || 1 : 1;
    let revokedSessions = false;

    const clearing = clear_passcode === true || passcode === null;
    if (clearing) {
      nextHash = null;
      nextView = false;
      nextEdit = false;
      nextVersion += 1;
      revokedSessions = true;
    } else {
      if (typeof passcode === 'string') {
        nextHash = await hashPassword(passcode);
        nextVersion += 1;
        revokedSessions = true;
      }
      if (require_for_view !== undefined) nextView = require_for_view === true;
      if (require_for_edit !== undefined) nextEdit = require_for_edit === true;
      if ((nextView || nextEdit) && !nextHash) {
        throw makePolicyError(400, 'Set a passcode before enabling view or edit protection');
      }
    }

    if (existing) {
      await client.query(
        `UPDATE tree_passcode
            SET passcode_hash = $1,
                require_for_view = $2,
                require_for_edit = $3,
                passcode_version = $4,
                updated_at = now()
          WHERE tree_id = $5`,
        [nextHash, nextView, nextEdit, nextVersion, treeId]
      );
    } else {
      await client.query(
        `INSERT INTO tree_passcode
           (tree_id, passcode_hash, require_for_view, require_for_edit, passcode_version)
         VALUES ($1, $2, $3, $4, $5)`,
        [treeId, nextHash, nextView, nextEdit, nextVersion]
      );
    }

    return {
      has_passcode: Boolean(nextHash),
      require_for_view: nextView,
      require_for_edit: nextEdit,
      passcode_version: nextVersion,
      revoked_sessions: revokedSessions,
    };
  }, db);
}

module.exports = {
  GATE_COOKIE_TTL_SECONDS,
  GATE_COOKIE_TTL_MS,
  PASSCODE_TTL_SECONDS: GATE_COOKIE_TTL_SECONDS,
  PASSCODE_TTL_MS: GATE_COOKIE_TTL_MS,
  getGateCookieName,
  getGateClearOptions,
  getGateCookieOptions,
  setGateCookie,
  clearGateCookie,
  signGateToken,
  verifyGateToken,
  loadGatePolicy,
  getPasscodeCookieName: getGateCookieName,
  getPasscodeClearOptions: getGateClearOptions,
  getPasscodeCookieOptions: getGateCookieOptions,
  setPasscodeCookie: setGateCookie,
  clearPasscodeCookie: clearGateCookie,
  signPasscodeCookie: signGateToken,
  verifyPasscodeCookie: verifyGateToken,
  getPasscodePolicy: loadGatePolicy,
  verifyVillagePasscode,
  updatePasscodePolicy,
};
