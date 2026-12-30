// In-memory Postgres (pg-mem) for local dev/testing without a real database.
// Activated only when USE_MOCK_DB === '1' && NODE_ENV !== 'production' (see client.js).
// Data is ephemeral and resets on every restart.
const { newDb, DataType } = require('pg-mem');
const { randomUUID } = require('crypto');

let singletonPool;

function createFreshMockPool() {
  const db = newDb();

  db.public.registerFunction({
    name: 'gen_random_uuid',
    returns: DataType.uuid,
    // impure ensures pg-mem calls this per row so primary keys never collide.
    impure: true,
    implementation: () => randomUUID(),
  });

  const pg = db.adapters.createPg();
  const pool = new pg.Pool();
  pool.isMockPool = true;
  return pool;
}

function createMockPool() {
  if (!singletonPool) {
    singletonPool = createFreshMockPool();
  }
  return singletonPool;
}

module.exports = { createMockPool, createFreshMockPool };
