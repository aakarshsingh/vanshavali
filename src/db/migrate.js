require('dotenv').config({ quiet: true }); // load .env when run standalone (npm run migrate)
const fs = require('fs');
const path = require('path');
const pool = require('./client');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const MIGRATION_LOCK_KEY = 428197421;

function listMigrationFiles() {
  if (!fs.existsSync(MIGRATIONS_DIR)) return [];
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();
}

async function runMigrations(targetPool = pool) {
  const client = await targetPool.connect();
  const useAdvisoryLock = targetPool.isMockPool !== true;
  let lockHeld = false;
  const applied = [];

  try {
    if (useAdvisoryLock) {
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
      lockHeld = true;
    }

    // Check information_schema before CREATE TABLE IF NOT EXISTS so repeated
    // runs on pg-mem do not hit its AST-coverage check on existing tables.
    const tableCheck = await client.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = 'schema_migrations'`
    );
    if (tableCheck.rows.length === 0) {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `);
    }

    const existing = await client.query('SELECT version FROM schema_migrations');
    const appliedSet = new Set(existing.rows.map((row) => row.version));

    for (const file of listMigrationFiles()) {
      if (appliedSet.has(file)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    return { applied };
  } finally {
    if (lockHeld) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
      } catch (unlockErr) {
        console.error('Failed to release migration advisory lock:', unlockErr.message);
      }
    }
    client.release();
  }
}

module.exports = { runMigrations, MIGRATION_LOCK_KEY };

if (require.main === module) {
  runMigrations()
    .then(({ applied }) => {
      console.log(
        applied.length > 0
          ? `Migrations applied: ${applied.join(', ')}`
          : 'Migrations up to date.'
      );
      return pool.end();
    })
    .catch((err) => {
      console.error('Migration failed:', err.message);
      pool.end().finally(() => process.exit(1));
    });
}
