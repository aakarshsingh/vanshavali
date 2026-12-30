const express = require('express');
const helmet = require('helmet');

const JSON_BODY_LIMIT = '16kb';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ALLOWED_FETCH_SITES = new Set(['same-origin', 'none']);

// Railway puts two proxies in front of the app and sends X-Forwarded-For as
// "visitor, edge", so trusting two hops makes req.ip the visitor's address.
function configureTrustProxy(app) {
  app.set('trust proxy', 2);
}

function securityHeaders() {
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    hsts: {
      maxAge: 31536000,
      includeSubDomains: true,
    },
    frameguard: { action: 'deny' },
    noSniff: true,
    referrerPolicy: { policy: 'same-origin' },
  });
}

function jsonBodyParser() {
  return express.json({ limit: JSON_BODY_LIMIT });
}

function apiCacheControl(req, res, next) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.vary('Cookie');
  next();
}

function parseHost(urlValue) {
  try {
    return new URL(urlValue).host.toLowerCase();
  } catch {
    return null;
  }
}

// Defense-in-depth CSRF protection for mutating API routes:
// 1. Reject cross-site Sec-Fetch-Site headers from modern browsers.
// 2. Verify Origin (or Referer fallback) matches the request Host.
// 3. Require Content-Type: application/json so HTML forms cannot forge writes.
function csrfProtection(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();

  const fetchSite = (req.get('sec-fetch-site') || '').trim().toLowerCase();
  if (fetchSite && !ALLOWED_FETCH_SITES.has(fetchSite)) {
    return res.status(403).json({ error: 'Cross-site request blocked' });
  }

  const expectedHost = (req.get('host') || '').trim().toLowerCase();
  const origin = req.get('origin');
  if (origin !== undefined) {
    const originHost = parseHost(origin);
    if (!originHost || !expectedHost || originHost !== expectedHost) {
      return res.status(403).json({ error: 'Cross-origin request blocked' });
    }
  } else {
    const referer = req.get('referer');
    if (referer !== undefined) {
      const refererHost = parseHost(referer);
      if (!refererHost || !expectedHost || refererHost !== expectedHost) {
        return res.status(403).json({ error: 'Cross-origin request blocked' });
      }
    }
  }

  const contentType = (req.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    return res.status(415).json({ error: 'Content-Type must be application/json' });
  }

  return next();
}

function applySecurityMiddleware(app) {
  configureTrustProxy(app);
  app.use(securityHeaders());
  app.use(jsonBodyParser());
  app.use((req, res, next) => {
    req.body ??= {};
    next();
  });
  app.use('/api', apiCacheControl, csrfProtection);
}

module.exports = {
  JSON_BODY_LIMIT,
  configureTrustProxy,
  securityHeaders,
  jsonBodyParser,
  apiCacheControl,
  csrfProtection,
  applySecurityMiddleware,
};
