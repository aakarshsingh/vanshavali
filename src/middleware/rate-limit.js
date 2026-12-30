const { rateLimit } = require('express-rate-limit');
const pool = require('../db/client');

function createRateLimiter({
  windowMs = 60 * 1000,
  limit = 60,
  message = 'Too many requests, please try again later',
  keyGenerator,
  skip,
} = {}) {
  const opts = {
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).json({ error: message });
    },
  };
  if (keyGenerator) opts.keyGenerator = keyGenerator;
  if (skip) opts.skip = skip;
  return rateLimit(opts);
}

// Broad API rate limiter mounted before auth/DB routes (protects all /api endpoints).
const apiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  limit: 300,
  message: 'Too many requests, please try again later',
});

// Generous page limiter for HTML entry routes serving SPA shells via sendFile.
const pageLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  limit: 600,
  message: 'Too many requests, please try again later',
});

// Strict authentication limiter for login and super-admin bootstrap.
const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Too many authentication attempts, please try again later',
});

// Village passcode unlock limiter scoped per IP + village slug.
const passcodeLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Too many passcode attempts, please try again later',
  keyGenerator: (req) => `${req.ip}:${(req.params && req.params.slug) || ''}`,
});

// Public write limiter for person/relationship/tree/change mutations.
const mutationLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  limit: 30,
  message: 'Too many edit requests, please slow down',
});

// Anthropic transliteration endpoint limiter.
const transliterateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  limit: 30,
  message: 'Too many transliteration requests, please slow down',
});

// Caps queued pending submissions per village and per client token so anonymous
// contributors cannot exhaust the moderation queue.
function pendingQueueGuard({
  db = pool,
  maxPendingPerVillage = 200,
  maxPendingPerToken = 20,
} = {}) {
  return async function checkPendingQueueCap(req, res, next) {
    if (req.admin) return next();
    const treeId = req.tree && req.tree.id;
    if (!treeId) return next();
    try {
      const villageCount = await db.query(
        `SELECT COUNT(*) AS count
           FROM change_request
          WHERE tree_id = $1 AND status = 'pending'`,
        [treeId]
      );
      if (parseInt(villageCount.rows[0].count, 10) >= maxPendingPerVillage) {
        return res.status(429).json({ error: 'Pending review queue is full for this village' });
      }

      const clientToken = req.get('x-client-token') || (req.body && req.body.client_token);
      if (clientToken && typeof clientToken === 'string') {
        const tokenCount = await db.query(
          `SELECT COUNT(*) AS count
             FROM change_request
            WHERE tree_id = $1 AND status = 'pending' AND client_token = $2`,
          [treeId, clientToken]
        );
        if (parseInt(tokenCount.rows[0].count, 10) >= maxPendingPerToken) {
          return res.status(429).json({ error: 'Too many pending submissions from this browser' });
        }
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = {
  createRateLimiter,
  apiLimiter,
  pageLimiter,
  authLimiter,
  passcodeLimiter,
  mutationLimiter,
  transliterateLimiter,
  pendingQueueGuard,
};
