// Database pool. In production this is always a real pg.Pool driven by DATABASE_URL.
// For local dev/testing, USE_MOCK_DB === '1' (strictly outside production) swaps in
// an in-memory pg-mem pool (see mock-pool.js).
const DEFAULT_STATEMENT_TIMEOUT_MS = 10000;

function parseStatementTimeout(raw) {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_STATEMENT_TIMEOUT_MS;
}

const useMockDb = process.env.USE_MOCK_DB === '1' && process.env.NODE_ENV !== 'production';
let pool;

if (useMockDb) {
  pool = require('./mock-pool').createMockPool();
} else {
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    statement_timeout: parseStatementTimeout(process.env.PG_STATEMENT_TIMEOUT_MS),
  });
}

if (typeof pool.on === 'function') {
  pool.on('error', (err) => {
    console.error('Unexpected database pool error:', err.message);
  });
}

module.exports = pool;
