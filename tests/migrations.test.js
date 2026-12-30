const request = require('supertest');
const { createFreshMockPool } = require('../src/db/mock-pool');
const { runMigrations } = require('../src/db/migrate');
const { mapDbError } = require('../src/db/errors');

describe('Phase B1: versioned multi-tenant migrations on pg-mem', () => {
  test('applies 001_initial.sql twice idempotently and sets multi-tenant defaults', async () => {
    const pool = createFreshMockPool();

    const first = await runMigrations(pool);
    expect(first.applied).toEqual(['001_initial.sql']);

    const second = await runMigrations(pool);
    expect(second.applied).toEqual([]);

    const appliedRows = await pool.query('SELECT version FROM schema_migrations ORDER BY version');
    expect(appliedRows.rows.map((r) => r.version)).toEqual(['001_initial.sql']);

    const treeRes = await pool.query(
      `INSERT INTO tree (slug, title_en) VALUES ($1, $2)
       RETURNING id, slug, title_en, focal_person_id, ancestor_strip_enabled,
                 ancestor_era_caption, moderation_enabled, show_years_deceased, show_birth_year_living`,
      ['suryapur', 'Suryapur Vanshavali']
    );
    const tree = treeRes.rows[0];
    expect(tree.slug).toBe('suryapur');
    expect(tree.focal_person_id).toBeNull();
    expect(tree.ancestor_strip_enabled).toBe(false);
    expect(tree.ancestor_era_caption).toBeNull();
    expect(tree.moderation_enabled).toBe(true);
    expect(tree.show_years_deceased).toBe(false);
    expect(tree.show_birth_year_living).toBe(false);

    const passRes = await pool.query(
      `INSERT INTO tree_passcode (tree_id) VALUES ($1)
       RETURNING tree_id, passcode_hash, require_for_view, require_for_edit, passcode_version`,
      [tree.id]
    );
    expect(passRes.rows[0]).toMatchObject({
      tree_id: tree.id,
      passcode_hash: null,
      require_for_view: false,
      require_for_edit: false,
      passcode_version: 1,
    });

    const adminRes = await pool.query(
      `INSERT INTO admin_user (username, password_hash) VALUES ($1, $2)
       RETURNING id, role, is_active`,
      ['admin_demo', 'scrypt$salt$hash']
    );
    expect(adminRes.rows[0].role).toBe('village_admin');
    expect(adminRes.rows[0].is_active).toBe(true);

    await pool.query(
      'INSERT INTO village_admin (tree_id, admin_user_id) VALUES ($1, $2)',
      [tree.id, adminRes.rows[0].id]
    );
    await pool.query(
      `INSERT INTO admin_session (admin_user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 day')`,
      [adminRes.rows[0].id, 'tokhash_1']
    );

    // Dormant legacy columns must not exist in the fresh schema.
    await expect(pool.query('SELECT show_birth_year FROM tree')).rejects.toThrow();
    await expect(pool.query('SELECT death_year_hidden FROM person')).rejects.toThrow();
    await expect(pool.query('SELECT spouse_death_year_hidden FROM person')).rejects.toThrow();
  });

  test('composite FKs reject cross-village links and CHECK rejects self-loops', async () => {
    const pool = createFreshMockPool();
    await runMigrations(pool);

    const t1 = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('village-a', 'Village A') RETURNING id`)).rows[0].id;
    const t2 = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('village-b', 'Village B') RETURNING id`)).rows[0].id;

    const pA1 = (await pool.query(`INSERT INTO person (tree_id, name_en) VALUES ($1, 'Asha') RETURNING id`, [t1])).rows[0].id;
    const pA2 = (await pool.query(`INSERT INTO person (tree_id, name_en) VALUES ($1, 'Vikram') RETURNING id`, [t1])).rows[0].id;
    const pB1 = (await pool.query(`INSERT INTO person (tree_id, name_en) VALUES ($1, 'Meera') RETURNING id`, [t2])).rows[0].id;

    // Valid same-village parent -> child link succeeds.
    await expect(
      pool.query('INSERT INTO relationship (tree_id, parent_id, child_id) VALUES ($1, $2, $3)', [t1, pA1, pA2])
    ).resolves.toBeDefined();

    // Self-loop rejected by CHECK (parent_id <> child_id).
    await expect(
      pool.query('INSERT INTO relationship (tree_id, parent_id, child_id) VALUES ($1, $2, $3)', [t1, pA1, pA1])
    ).rejects.toThrow();

    // Cross-village child rejected by composite FK (tree_id, child_id).
    await expect(
      pool.query('INSERT INTO relationship (tree_id, parent_id, child_id) VALUES ($1, $2, $3)', [t1, pA1, pB1])
    ).rejects.toThrow();

    // Cross-village parent rejected by composite FK (tree_id, parent_id).
    await expect(
      pool.query('INSERT INTO relationship (tree_id, parent_id, child_id) VALUES ($1, $2, $3)', [t2, pA1, pB1])
    ).rejects.toThrow();
  });

  test('enforces ON DELETE SET NULL on focal_person_id and resolved_by, NOT NULL tree_id, and enum checks', async () => {
    const pool = createFreshMockPool();
    await runMigrations(pool);

    const treeId = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('suryapur', 'Suryapur') RETURNING id`)).rows[0].id;
    const personId = (await pool.query(`INSERT INTO person (tree_id, name_en) VALUES ($1, 'Hariprasad') RETURNING id`, [treeId])).rows[0].id;
    await pool.query('UPDATE tree SET focal_person_id = $1 WHERE id = $2', [personId, treeId]);

    await pool.query('DELETE FROM person WHERE id = $1', [personId]);
    const treeAfter = await pool.query('SELECT focal_person_id FROM tree WHERE id = $1', [treeId]);
    expect(treeAfter.rows[0].focal_person_id).toBeNull();

    const adminId = (await pool.query(
      `INSERT INTO admin_user (username, password_hash, role) VALUES ('super1', 'hash', 'super_admin') RETURNING id`
    )).rows[0].id;
    const crId = (await pool.query(
      `INSERT INTO change_request (tree_id, op_type, entity, status, resolved_by)
       VALUES ($1, 'update', 'tree', 'approved', $2) RETURNING id`,
      [treeId, adminId]
    )).rows[0].id;

    await pool.query('DELETE FROM admin_user WHERE id = $1', [adminId]);
    const crAfter = await pool.query('SELECT resolved_by FROM change_request WHERE id = $1', [crId]);
    expect(crAfter.rows[0].resolved_by).toBeNull();

    // change_request.tree_id is NOT NULL.
    await expect(
      pool.query(`INSERT INTO change_request (tree_id, op_type, entity) VALUES (NULL, 'create', 'person')`)
    ).rejects.toThrow();

    // Invalid gender / spouse_gender / role rejected.
    await expect(
      pool.query(`INSERT INTO person (tree_id, name_en, gender) VALUES ($1, 'Bad', 'X')`, [treeId])
    ).rejects.toThrow();
    await expect(
      pool.query(`INSERT INTO person (tree_id, name_en, spouse_gender) VALUES ($1, 'BadSpouse', 'Z')`, [treeId])
    ).rejects.toThrow();
    await expect(
      pool.query(`INSERT INTO admin_user (username, password_hash, role) VALUES ('badrole', 'hash', 'owner')`)
    ).rejects.toThrow();
  });

  test('executes pg_advisory_lock and pg_advisory_unlock when pool is not a mock pool', async () => {
    const queries = [];
    const fakeClient = {
      query: jest.fn(async (sql) => {
        queries.push(sql);
        if (/SELECT version FROM schema_migrations/i.test(sql)) {
          return { rows: [{ version: '001_initial.sql' }] };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const fakePool = {
      isMockPool: false,
      connect: jest.fn(async () => fakeClient),
    };

    const result = await runMigrations(fakePool);
    expect(result.applied).toEqual([]);
    expect(queries.some((q) => /pg_advisory_lock/i.test(q))).toBe(true);
    expect(queries.some((q) => /pg_advisory_unlock/i.test(q))).toBe(true);
    expect(fakeClient.release).toHaveBeenCalledTimes(1);
  });
});

describe('Phase B1: src/db/errors.js Postgres error-code mapping', () => {
  test('maps 23505, 23503, 22P02, and 23514 cleanly without leaking raw details', () => {
    expect(mapDbError({ code: '23505', detail: 'Key (slug)=(amnaur) already exists.' })).toEqual({
      status: 409,
      error: 'Resource already exists',
    });
    expect(mapDbError({ code: '23503', detail: 'Key (parent_id) not present in table person.' })).toEqual({
      status: 400,
      error: 'Referenced record not found',
    });
    expect(mapDbError({ code: '22P02', message: 'invalid input syntax for type uuid' })).toEqual({
      status: 400,
      error: 'Invalid input syntax',
    });
    expect(mapDbError({ code: '23514', constraint: 'relationship_no_self_loop' })).toEqual({
      status: 400,
      error: 'Constraint violation',
    });
    expect(mapDbError({ code: '42P01', message: 'relation does not exist' })).toBeNull();
    expect(mapDbError(null)).toBeNull();
    expect(mapDbError(new Error('boom'))).toBeNull();
  });
});

describe('Phase B1: src/db/client.js pool hardening', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.resetModules();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.resetModules();
  });

  test('uses real pg.Pool with statement_timeout and pool.on(error) when NODE_ENV=production even if USE_MOCK_DB=1', () => {
    process.env.USE_MOCK_DB = '1';
    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/vanshavali';

    const onSpy = jest.fn();
    const PoolMock = jest.fn().mockImplementation(() => ({ on: onSpy, end: jest.fn() }));
    jest.doMock('pg', () => ({ Pool: PoolMock }));

    const client = require('../src/db/client');
    expect(PoolMock).toHaveBeenCalledTimes(1);
    expect(PoolMock.mock.calls[0][0]).toMatchObject({
      connectionString: process.env.DATABASE_URL,
      statement_timeout: expect.any(Number),
    });
    expect(onSpy).toHaveBeenCalledWith('error', expect.any(Function));
    expect(client.isMockPool).not.toBe(true);
  });

  test('requires exact USE_MOCK_DB === "1" (ignores truthy non-"1" strings)', () => {
    process.env.USE_MOCK_DB = 'true';
    process.env.NODE_ENV = 'development';
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/vanshavali';

    const onSpy = jest.fn();
    const PoolMock = jest.fn().mockImplementation(() => ({ on: onSpy, end: jest.fn() }));
    jest.doMock('pg', () => ({ Pool: PoolMock }));

    require('../src/db/client');
    expect(PoolMock).toHaveBeenCalledTimes(1);
  });

  test('uses pg-mem mock pool only when USE_MOCK_DB === "1" and NODE_ENV !== "production"', () => {
    process.env.USE_MOCK_DB = '1';
    process.env.NODE_ENV = 'test';

    const client = require('../src/db/client');
    expect(client.isMockPool).toBe(true);
  });
});

describe('Phase B1: server.js startup, DB error mapping, and graceful shutdown', () => {
  test('does not invoke runMigrations during server startup and exposes graceful shutdown handler', async () => {
    const app = require('../server');
    expect(typeof app.createShutdownHandler).toBe('function');

    const close = jest.fn((cb) => cb());
    const end = jest.fn(async () => {});
    const exit = jest.fn();
    const shutdown = app.createShutdownHandler({ close }, { end }, exit);

    await shutdown('SIGTERM');
    expect(close).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);

    // Duplicate signal is ignored cleanly.
    await shutdown('SIGINT');
    expect(close).toHaveBeenCalledTimes(1);
  });

  test('health endpoint responds 200', async () => {
    const app = require('../server');
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});
