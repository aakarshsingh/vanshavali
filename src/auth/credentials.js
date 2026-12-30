const crypto = require('crypto');
const { promisify } = require('util');

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };
const TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const MIN_SECRET_BYTES = 32;
const HEX_RE = /^[0-9a-f]+$/i;
const DUMMY_SALT = '00112233445566778899aabbccddeeff';

let devFallbackSecret = null;

function assertProductionSecret(env = process.env) {
  if (env.NODE_ENV !== 'production') return;
  const secret = env.SESSION_SECRET;
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < MIN_SECRET_BYTES) {
    throw new Error(
      `SESSION_SECRET must be set and at least ${MIN_SECRET_BYTES} bytes in production`
    );
  }
}

function getSessionSecret(env = process.env) {
  assertProductionSecret(env);
  if (typeof env.SESSION_SECRET === 'string' && env.SESSION_SECRET.length > 0) {
    return env.SESSION_SECRET;
  }
  if (typeof env.JWT_SECRET === 'string' && env.JWT_SECRET.length > 0) {
    return env.JWT_SECRET;
  }
  if (!devFallbackSecret) {
    devFallbackSecret = crypto.randomBytes(32).toString('hex');
    console.warn(
      '[auth] SESSION_SECRET not set; using a random per-boot secret; ' +
      'sessions will not survive a restart.'
    );
  }
  return devFallbackSecret;
}

// Fail fast on startup in production if SESSION_SECRET is missing or weak.
assertProductionSecret(process.env);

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

// Always runs scrypt even when the account or stored hash is absent so login
// timing cannot be used to enumerate valid usernames.
async function verifyPasswordConstantTime(plain, hash) {
  const input = typeof plain === 'string' ? plain : '';
  const parts = typeof hash === 'string' ? hash.split('$') : [];
  const validFormat = (
    parts.length === 3
    && parts[0] === 'scrypt'
    && Boolean(parts[1])
    && parts[2].length === SCRYPT_KEYLEN * 2
    && HEX_RE.test(parts[2])
  );
  if (!validFormat) {
    try {
      await scryptAsync(input, DUMMY_SALT, SCRYPT_KEYLEN, SCRYPT_OPTS);
    } catch { /* ignore dummy derivation error */ }
    return false;
  }
  return verifyPassword(input, hash);
}

function generateOpaqueToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hashSessionToken(token, env = process.env) {
  if (!token || typeof token !== 'string') {
    throw new Error('Token must be a non-empty string');
  }
  return crypto.createHmac('sha256', getSessionSecret(env)).update(token).digest('hex');
}

function hmacBase64Url(input, env = process.env) {
  return crypto.createHmac('sha256', getSessionSecret(env)).update(input).digest('base64url');
}

function signToken(payload, ttlSeconds = TOKEN_TTL_SECONDS, env = process.env) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({
    ...payload,
    iat: now,
    exp: now + ttlSeconds,
  })).toString('base64url');
  const sig = hmacBase64Url(`${header}.${body}`, env);
  return `${header}.${body}.${sig}`;
}

function verifyToken(token, env = process.env) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  try {
    const expected = Buffer.from(hmacBase64Url(`${header}.${body}`, env), 'utf8');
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

module.exports = {
  MIN_SECRET_BYTES,
  assertProductionSecret,
  getSessionSecret,
  hashPassword,
  verifyPassword,
  verifyPasswordConstantTime,
  generateOpaqueToken,
  hashSessionToken,
  signToken,
  verifyToken,
};
