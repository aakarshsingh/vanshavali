// Phase E1: SQL integration tests on pg-mem.
//
// pg-mem parses FOR UPDATE and BEGIN/ROLLBACK but neither blocks nor undoes
// writes across calls, so a plain pg-mem pool cannot prove locking or atomicity.
// The pool below adds the two PostgreSQL behaviours these tests depend on:
//   - a `SELECT ... FOR UPDATE` waits until the transaction holding the lock ends
//   - ROLLBACK restores the data as it was before the transaction's first write
// The lock is taken only by FOR UPDATE, so dropping it from src/ fails the tests.

process.env.SESSION_SECRET = 'phase-e1-sql-integration-secret-at-least-32-bytes';

jest.mock('../src/db/client', () => {
  const { newDb, DataType } = require('pg-mem');
  const { randomUUID } = require('crypto');
  const db = newDb();
  db.public.registerFunction({
    name: 'gen_random_uuid', returns: DataType.uuid, impure: true, implementation: () => randomUUID(),
  });
  const { Pool } = db.adapters.createPg();
  const inner = new Pool();
  let lockTail = Promise.resolve();

  async function connect() {
    const client = await inner.connect();
    let snapshot = null;
    let releaseLock = null;
    const endTransaction = () => {
      snapshot = null;
      if (releaseLock) releaseLock();
      releaseLock = null;
    };
    return {
      isMockPool: true,
      release: () => client.release(),
      async query(sql, params) {
        if (/^\s*ROLLBACK/i.test(sql)) {
          if (snapshot) snapshot.restore();
          endTransaction();
          return { rows: [] };
        }
        if (/^\s*COMMIT/i.test(sql)) {
          endTransaction();
          return { rows: [] };
        }
        if (/\bFOR UPDATE\b/i.test(sql) && !releaseLock) {
          const previous = lockTail;
          lockTail = new Promise((resolve) => { releaseLock = resolve; });
          await previous;
        }
        if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql) && !snapshot) snapshot = db.backup();
        return client.query(sql, params);
      },
    };
  }

  return { isMockPool: true, query: (sql, params) => inner.query(sql, params), connect };
});

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const pool = require('../src/db/client');
const { runMigrations } = require('../src/db/migrate');
const { mapDbError } = require('../src/db/errors');
const { createSession, getSessionCookieName } = require('../src/services/sessions');
const {
  applyChange,
  withTransaction,
  wouldCreateCycle,
  approveChangeRequest,
  revertChangeRequest,
} = require('../src/services/mutations');
const { recordPending } = require('../src/services/changelog');
const { reconcileLineage } = require('../src/routes/lineage');
const app = require('../server');

let migrationRuns;
let slugCounter = 0;

const one = async (sql, params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, params) => (await pool.query(sql, params)).rows;

async function createVillage() {
  slugCounter += 1;
  return one('INSERT INTO tree (slug, title_en) VALUES ($1, $2) RETURNING *', [`village-${slugCounter}`, 'Village']);
}

function addPerson(treeId, payload) {
  return withTransaction(async (c) => (
    await applyChange(c, { treeId, op_type: 'create', entity: 'person', payload })
  ).after.person);
}

const link = (treeId, parentId, childId) => withTransaction((c) => applyChange(c, {
  treeId, op_type: 'create', entity: 'relationship', payload: { parent_id: parentId, child_id: childId },
}));

const edges = (treeId) => all('SELECT parent_id, child_id FROM relationship WHERE tree_id = $1', [treeId]);

beforeAll(async () => {
  migrationRuns = [await runMigrations(pool), await runMigrations(pool)];
});

describe('Phase E1: versioned migrations and tenant constraints', () => {
  test('every migration file is applied once, in order, and recorded', async () => {
    const files = fs.readdirSync(path.join(__dirname, '..', 'src', 'db', 'migrations'))
      .filter((f) => f.endsWith('.sql')).sort();
    expect(migrationRuns).toEqual([{ applied: files }, { applied: [] }]);
    const recorded = await all('SELECT version FROM schema_migrations');
    expect(recorded.map((r) => r.version).sort()).toEqual(files);
  });

  test('a person with links cannot be moved into another village', async () => {
    const a = await createVillage();
    const b = await createVillage();
    const parent = await addPerson(a.id, { name_en: 'Asha' });
    await addPerson(a.id, { name_en: 'Vikram', parent_id: parent.id });

    await expect(pool.query('UPDATE person SET tree_id = $1 WHERE id = $2', [b.id, parent.id])).rejects.toThrow();
    expect((await one('SELECT tree_id FROM person WHERE id = $1', [parent.id])).tree_id).toBe(a.id);
  });

  test('duplicate slugs and links raise 23505, which maps to a clean 409', async () => {
    const v = await createVillage();
    const parent = await addPerson(v.id, { name_en: 'Asha' });
    const child = await addPerson(v.id, { name_en: 'Vikram', parent_id: parent.id });

    const duplicates = [
      pool.query('INSERT INTO tree (slug) VALUES ($1)', [v.slug]),
      link(v.id, parent.id, child.id),
    ];
    for (const attempt of duplicates) {
      const err = await attempt.then(() => null, (e) => e);
      expect(err).toMatchObject({ code: '23505' });
      expect(mapDbError(err)).toEqual({ status: 409, error: 'Resource already exists' });
    }
    expect(await edges(v.id)).toHaveLength(1);
  });

  test('deleting one village removes all of its rows and none of its neighbour\'s', async () => {
    const a = await createVillage();
    const b = await createVillage();
    for (const v of [a, b]) {
      const parent = await addPerson(v.id, { name_en: 'Parent' });
      await addPerson(v.id, { name_en: 'Child', parent_id: parent.id });
      await recordPending(null, { tree_id: v.id, op_type: 'create', entity: 'person', payload: { name_en: 'Queued' } });
      await pool.query('INSERT INTO tree_passcode (tree_id) VALUES ($1)', [v.id]);
    }

    await pool.query('DELETE FROM tree WHERE id = $1', [a.id]);

    for (const table of ['person', 'relationship', 'change_request', 'tree_passcode']) {
      expect(await all(`SELECT tree_id FROM ${table} WHERE tree_id = $1`, [a.id])).toEqual([]);
      expect((await all(`SELECT tree_id FROM ${table} WHERE tree_id = $1`, [b.id])).length).toBeGreaterThan(0);
    }
  });
});

describe('Phase E1: cycle rejection', () => {
  test('rejects a cycle at every depth of a chain and leaves the links unchanged', async () => {
    const v = await createVillage();
    const chain = [await addPerson(v.id, { name_en: 'P0' })];
    for (let i = 1; i < 5; i++) {
      chain.push(await addPerson(v.id, { name_en: `P${i}`, parent_id: chain[i - 1].id }));
    }
    const before = await edges(v.id);

    for (const descendant of chain) {
      await expect(link(v.id, descendant.id, chain[0].id)).rejects.toMatchObject({ code: 'CYCLE_DETECTED', status: 400 });
    }
    expect(await edges(v.id)).toEqual(before);

    // A second parent that is not a descendant is not a cycle.
    const outsider = await addPerson(v.id, { name_en: 'Outsider' });
    await expect(link(v.id, outsider.id, chain[4].id)).resolves.toBeDefined();
  });

  test('terminates when the stored graph is already cyclic', async () => {
    const v = await createVillage();
    const [a, b, c] = [
      await addPerson(v.id, { name_en: 'A' }),
      await addPerson(v.id, { name_en: 'B' }),
      await addPerson(v.id, { name_en: 'C' }),
    ];
    for (const [p, ch] of [[a, b], [b, a]]) {
      await pool.query('INSERT INTO relationship (tree_id, parent_id, child_id) VALUES ($1, $2, $3)', [v.id, p.id, ch.id]);
    }
    expect(await wouldCreateCycle(pool, v.id, a.id, c.id)).toBe(false);
    expect(await wouldCreateCycle(pool, v.id, a.id, b.id)).toBe(true);
  });
});

describe('Phase E1: transaction atomicity', () => {
  test('a failure part-way through a transaction undoes its earlier writes', async () => {
    const v = await createVillage();
    await expect(withTransaction(async (c) => {
      await applyChange(c, { treeId: v.id, op_type: 'create', entity: 'person', payload: { name_en: 'Ghost' } });
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(await all('SELECT id FROM person WHERE tree_id = $1', [v.id])).toEqual([]);
  });

  test('a lineage save that fails part-way restores the original chain', async () => {
    const v = await createVillage();
    const elder = await addPerson(v.id, { name_en: 'Elder' });
    const focal = await addPerson(v.id, { name_en: 'Focal', parent_id: elder.id });
    const before = await edges(v.id);

    await expect(withTransaction((c) => reconcileLineage(
      c, v.id, [{ name_en: 'New Elder' }, { name_en: ' ' }], { focalPersonId: focal.id }
    ))).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    const names = await all('SELECT name_en FROM person WHERE tree_id = $1', [v.id]);
    expect(names.map((p) => p.name_en).sort()).toEqual(['Elder', 'Focal']);
    expect(await edges(v.id)).toEqual(before);
    expect(await all('SELECT id FROM change_request WHERE tree_id = $1', [v.id])).toEqual([]);
  });

  test('approving a change that cannot be applied leaves it pending', async () => {
    const v = await createVillage();
    const a = await addPerson(v.id, { name_en: 'A' });
    const b = await addPerson(v.id, { name_en: 'B', parent_id: a.id });
    const cr = await recordPending(null, {
      tree_id: v.id, op_type: 'create', entity: 'relationship', payload: { parent_id: b.id, child_id: a.id },
    });
    await expect(withTransaction((c) => approveChangeRequest(c, { treeId: v.id, changeId: cr.id })))
      .rejects.toMatchObject({ code: 'CYCLE_DETECTED' });
    expect((await one('SELECT status FROM change_request WHERE id = $1', [cr.id])).status).toBe('pending');
  });
});

describe('Phase E1: concurrent approve and revert under FOR UPDATE', () => {
  const settle = (promises) => Promise.allSettled(promises).then((results) => ({
    ok: results.filter((r) => r.status === 'fulfilled'),
    failed: results.filter((r) => r.status === 'rejected').map((r) => r.reason),
  }));

  test('parallel approvals apply once; parallel reverts undo once', async () => {
    const v = await createVillage();
    const cr = await recordPending(null, {
      tree_id: v.id, op_type: 'create', entity: 'person', payload: { name_en: 'Only Once' },
    });

    const approvals = await settle([1, 2, 3].map(() => withTransaction(
      (c) => approveChangeRequest(c, { treeId: v.id, changeId: cr.id })
    )));
    expect(approvals.ok).toHaveLength(1);
    expect(approvals.failed.map((e) => e.status)).toEqual([409, 409]);
    expect(await all('SELECT id FROM person WHERE tree_id = $1', [v.id])).toHaveLength(1);

    const reverts = await settle([1, 2].map(() => withTransaction(
      (c) => revertChangeRequest(c, { treeId: v.id, changeId: cr.id })
    )));
    expect(reverts.ok).toHaveLength(1);
    expect(reverts.failed.map((e) => e.status)).toEqual([409]);
    expect(await all('SELECT id FROM person WHERE tree_id = $1', [v.id])).toEqual([]);

    // One original row plus one audit row for the single revert.
    expect(await all('SELECT id FROM change_request WHERE tree_id = $1', [v.id])).toHaveLength(2);
  });

  test('a double-click over HTTP returns one 200 and one 409', async () => {
    const v = await createVillage();
    const admin = await one(
      `INSERT INTO admin_user (username, password_hash, role) VALUES ('double_click', 'x', 'village_admin') RETURNING id`
    );
    await pool.query('INSERT INTO village_admin (tree_id, admin_user_id) VALUES ($1, $2)', [v.id, admin.id]);
    const { token } = await createSession(admin.id, { db: pool });
    const cr = await recordPending(null, {
      tree_id: v.id, op_type: 'create', entity: 'person', payload: { name_en: 'Clicked Twice' },
    });
    const click = (action) => request(app)
      .post(`/api/v/${v.slug}/changes/${cr.id}/${action}`)
      .set('Content-Type', 'application/json')
      .set('Cookie', `${getSessionCookieName()}=${token}`)
      .send({});

    for (const action of ['approve', 'revert']) {
      const responses = await Promise.all([click(action), click(action)]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    }
  });
});
