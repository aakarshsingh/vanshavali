const pool = require('../db/client');
const { generateOpaqueToken, hashSessionToken } = require('../auth/credentials');

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function getSessionCookieName(env = process.env) {
  return env.NODE_ENV === 'production' ? '__Host-vanshavali_session' : 'vanshavali_session';
}

function getSessionClearOptions(env = process.env) {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: env.NODE_ENV === 'production',
    path: '/',
  };
}

function getSessionCookieOptions(env = process.env, ttlMs = SESSION_TTL_MS) {
  return {
    ...getSessionClearOptions(env),
    maxAge: ttlMs,
  };
}

function setSessionCookie(res, token, env = process.env) {
  res.cookie(getSessionCookieName(env), token, getSessionCookieOptions(env));
}

function clearSessionCookie(res, env = process.env) {
  res.clearCookie(getSessionCookieName(env), getSessionClearOptions(env));
}

async function createSession(adminUserId, { db = pool, ttlMs = SESSION_TTL_MS, env = process.env } = {}) {
  const token = generateOpaqueToken(32);
  const tokenHash = hashSessionToken(token, env);
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const { rows } = await db.query(
    `INSERT INTO admin_session (admin_user_id, token_hash, expires_at)
     VALUES ($1, $2, $3)
     RETURNING id, admin_user_id, expires_at, created_at`,
    [adminUserId, tokenHash, expiresAt]
  );
  return { token, session: rows[0] };
}

async function lookupSession(token, { db = pool, env = process.env } = {}) {
  if (!token || typeof token !== 'string') return null;
  let tokenHash;
  try {
    tokenHash = hashSessionToken(token, env);
  } catch {
    return null;
  }
  const { rows } = await db.query(
    `SELECT s.id AS session_id, s.expires_at,
            u.id, u.username, u.role, u.is_active
       FROM admin_session s
       INNER JOIN admin_user u ON u.id = s.admin_user_id
      WHERE s.token_hash = $1
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
        AND u.is_active = TRUE`,
    [tokenHash]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    sessionId: row.session_id,
    id: row.id,
    username: row.username,
    role: row.role,
    isActive: row.is_active === true,
  };
}

async function revokeSessionByToken(token, { db = pool, env = process.env } = {}) {
  if (!token || typeof token !== 'string') return false;
  const tokenHash = hashSessionToken(token, env);
  const { rowCount } = await db.query(
    `UPDATE admin_session
        SET revoked_at = now()
      WHERE token_hash = $1 AND revoked_at IS NULL`,
    [tokenHash]
  );
  return rowCount > 0;
}

async function revokeSessionById(sessionId, { db = pool } = {}) {
  const { rowCount } = await db.query(
    `UPDATE admin_session
        SET revoked_at = now()
      WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId]
  );
  return rowCount > 0;
}

async function revokeAllUserSessions(adminUserId, { db = pool } = {}) {
  const { rowCount } = await db.query(
    `UPDATE admin_session
        SET revoked_at = now()
      WHERE admin_user_id = $1 AND revoked_at IS NULL`,
    [adminUserId]
  );
  return rowCount;
}

async function pruneExpiredSessions({ db = pool } = {}) {
  const { rowCount } = await db.query(
    `DELETE FROM admin_session
      WHERE expires_at < now() - interval '7 days'
         OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')`
  );
  return rowCount;
}

module.exports = {
  SESSION_TTL_MS,
  getSessionCookieName,
  getSessionCookieOptions,
  getSessionClearOptions,
  setSessionCookie,
  clearSessionCookie,
  createSession,
  lookupSession,
  revokeSessionByToken,
  revokeSessionById,
  revokeAllUserSessions,
  pruneExpiredSessions,
};
