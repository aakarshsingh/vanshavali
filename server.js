require('dotenv').config({ quiet: true }); // load .env into process.env (no-op if absent)
const express = require('express');
const path = require('path');
const cookieParser = require('cookie-parser');
const pool = require('./src/db/client');
const { mapDbError } = require('./src/db/errors');
const { attachAdmin } = require('./src/middleware/auth');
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

app.use(express.json());
// Express 5 leaves req.body undefined when a request has no body (e.g. DELETE).
app.use((req, res, next) => {
  req.body ??= {};
  next();
});
app.use(cookieParser());
app.use(attachAdmin); // sets req.admin (or null) for every request before routers
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/changes', changesRouter);
app.use('/api/tree', treeRouter);
app.use('/api/persons', personsRouter);
app.use('/api/relationships', relationshipsRouter);
app.use('/api/lineage', lineageRouter);
app.use('/api/transliterate', transliterateRouter);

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
