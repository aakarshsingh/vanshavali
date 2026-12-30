require('dotenv').config({ quiet: true }); // load .env into process.env (no-op if absent)
const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const pool = require('./src/db/client');
const { mapDbError } = require('./src/db/errors');
const { applySecurityMiddleware } = require('./src/middleware/security');
const { apiLimiter, pageLimiter } = require('./src/middleware/rate-limit');
const { attachAdmin } = require('./src/middleware/auth');
const { resolveVillage, isValidVillageSlug } = require('./src/middleware/village');
const superRouter = require('./src/routes/super');
const gateRouter = require('./src/routes/gate');
const authRouter = require('./src/routes/auth');
const settingsRouter = require('./src/routes/settings');
const changesRouter = require('./src/routes/changes');
const treeRouter = require('./src/routes/tree');
const personsRouter = require('./src/routes/persons');
const relationshipsRouter = require('./src/routes/relationships');
const lineageRouter = require('./src/routes/lineage');
const transliterateRouter = require('./src/routes/transliterate');

const app = express();
const PORT = process.env.PORT || 3000;
const SHUTDOWN_TIMEOUT_MS = 10000;

const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_HTML = path.join(PUBLIC_DIR, 'index.html');
const ADMIN_HTML = path.join(PUBLIC_DIR, 'admin.html');
const SUPER_ADMIN_HTML = path.join(PUBLIC_DIR, 'super-admin.html');

applySecurityMiddleware(app);
app.use(cookieParser());

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Rate limit every /api route BEFORE session DB lookup (attachAdmin) and handlers.
app.use('/api', apiLimiter, attachAdmin);

app.use('/api/super', superRouter);

const villageRouter = express.Router({ mergeParams: true });
villageRouter.use('/', gateRouter);
villageRouter.use('/auth', authRouter);
villageRouter.use('/settings', settingsRouter);
villageRouter.use('/changes', changesRouter);
villageRouter.use('/tree', treeRouter);
villageRouter.use('/persons', personsRouter);
villageRouter.use('/relationships', relationshipsRouter);
villageRouter.use('/lineage', lineageRouter);
villageRouter.use('/transliterate', transliterateRouter);

app.use('/api/v/:slug', resolveVillage, villageRouter);

// Unmatched /api paths return JSON 404 rather than HTML.
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Page routing: `/` redirects to `/mock` without exposing a village directory.
app.get('/', (req, res) => {
  res.redirect(302, '/mock');
});

app.use(express.static(PUBLIC_DIR, { index: false }));

app.get('/admin', pageLimiter, (req, res) => {
  res.sendFile(fs.existsSync(SUPER_ADMIN_HTML) ? SUPER_ADMIN_HTML : ADMIN_HTML);
});

app.get('/mock', pageLimiter, (req, res) => {
  res.sendFile(INDEX_HTML);
});

app.get('/mock/admin', pageLimiter, (req, res) => {
  res.sendFile(ADMIN_HTML);
});

app.get('/:slug/admin', pageLimiter, (req, res, next) => {
  if (!isValidVillageSlug(req.params.slug)) return next();
  return res.sendFile(ADMIN_HTML);
});

app.get('/:slug', pageLimiter, (req, res, next) => {
  if (!isValidVillageSlug(req.params.slug)) return next();
  return res.sendFile(INDEX_HTML);
});

// Must stay last. Express 5's default handler logs the whole error, and JSON
// parse errors carry the raw body (and quote it in their message), which could
// put a password in the logs. So client errors log only their type.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const mappedDb = mapDbError(err);
  if (mappedDb) {
    console.error('%s %s db error:', req.method, req.path, mappedDb.status, err.code);
    return res.status(mappedDb.status).json({ error: mappedDb.error });
  }
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  const detail = status < 500 ? err.type || err.name : err.stack || err;
  console.error('%s %s error:', req.method, req.path, status, detail);
  res.status(status).json({ error: status < 500 ? 'Invalid request' : 'Internal server error' });
});

function createShutdownHandler(server, dbPool = pool, exitFn = process.exit) {
  let shuttingDown = false;
  return async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('Received %s, shutting down gracefully...', signal);

    const forceTimer = setTimeout(() => {
      console.error('Graceful shutdown timed out, forcing exit.');
      exitFn(1);
    }, SHUTDOWN_TIMEOUT_MS);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();

    try {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await dbPool.end();
      clearTimeout(forceTimer);
      exitFn(0);
    } catch (err) {
      clearTimeout(forceTimer);
      console.error('Error during shutdown:', err.message);
      exitFn(1);
    }
  };
}

function start() {
  const server = app.listen(PORT, (err) => {
    if (err) { // Express 5 reports listen failures here instead of throwing
      console.error('Failed to start server:', err.message);
      process.exit(1);
    }
    console.log('Server running on port %s', PORT);
  });

  const shutdown = createShutdownHandler(server, pool);
  process.once('SIGTERM', () => { shutdown('SIGTERM'); });
  process.once('SIGINT', () => { shutdown('SIGINT'); });
  return server;
}

app.start = start;
app.createShutdownHandler = createShutdownHandler;

if (require.main === module) {
  start();
}

module.exports = app;
