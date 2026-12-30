const crypto = require('crypto');
const { promisify } = require('util');

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };
const TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const HEX_RE = /^[0-9a-f]+$/i;

// Signing secret from env. If unset, generate a random per-boot secret so
// local dev works in degraded mode (sessions will not survive a restart).
// The secret value itself is never logged. Phase B2 replaces stateless tokens
// with DB-backed admin_session rows and fail-fast production secret checks.
const TOKEN_SECRET = process.env.SESSION_SECRET
  || process.env.JWT_SECRET
  || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET && !process.env.JWT_SECRET) {
  console.warn(
    '[auth] SESSION_SECRET/JWT_SECRET not set; using a random per-boot secret; ' +
    'admin sessions will not survive a restart.'
  );
}

async function hashPassword(plain) {
  if (!plain || typeof plain !== 'string') {
    throw new Error('Password must be a non-empty string');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(plain, salt, SCRYPT_KEYLEN, SCRYPT_OPTS);
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

async function verifyPassword(plain, hash) {
  if (!plain || !hash || typeof plain !== 'string' || typeof hash !== 'string') {
    return false;
  }
  const parts = hash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, storedHex] = parts;
  if (!salt || !storedHex || storedHex.length !== SCRYPT_KEYLEN * 2 || !HEX_RE.test(storedHex)) {
    return false;
  }
  try {
    const derived = await scryptAsync(plain, salt, SCRYPT_KEYLEN, SCRYPT_OPTS);
    const stored = Buffer.from(storedHex, 'hex');
    return stored.length === derived.length && crypto.timingSafeEqual(stored, derived);
  } catch {
    return false;
  }
}

function hmacBase64Url(input) {
  return crypto.createHmac('sha256', TOKEN_SECRET).update(input).digest('base64url');
}

function signToken(payload) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({
    ...payload,
    iat: now,
    exp: now + TOKEN_TTL_SECONDS,
  })).toString('base64url');
  const sig = hmacBase64Url(`${header}.${body}`);
  return `${header}.${body}.${sig}`;
}

// Returns the decoded payload, or null for any invalid/expired/garbage token.
// Never throws because callers (middleware) rely on null for unauthenticated state.
function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  try {
    const expected = Buffer.from(hmacBase64Url(`${header}.${body}`), 'utf8');
    const actual = Buffer.from(sig, 'utf8');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return null;
    }
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!decoded || typeof decoded !== 'object') return null;
    if (typeof decoded.exp !== 'number' || decoded.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

module.exports = { hashPassword, verifyPassword, signToken, verifyToken };
