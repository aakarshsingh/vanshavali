process.env.USE_MOCK_DB = '1';
process.env.SESSION_SECRET = 'test-secret-key-for-unit-tests-only-32bytes';
process.env.ANTHROPIC_API_KEY = 'test-key';

const request = require('supertest');
const pool = require('../src/db/client');
const { runMigrations } = require('../src/db/migrate');
const { createSession, getSessionCookieName } = require('../src/services/sessions');
const app = require('../server');
const { walkChain } = require('../src/routes/lineage');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('../src/auth/credentials');

// Helper: build persons + a linear chain of relationships from an ordered list.
function chainOf(names) {
  const persons = names.map((n, i) => ({ id: 'p' + i, name_en: n }));
  const relationships = [];
  for (let i = 0; i < persons.length - 1; i++) {
    relationships.push({ parent_id: persons[i].id, child_id: persons[i + 1].id });
  }
  return { persons, relationships };
}

describe('lineage walkChain', () => {
  test('peels the single-child chain above the focal', () => {
    const { persons, relationships } = chainOf(['Hariprasad', 'Dinanath', 'Mahendra Verma', 'Rajendra']);
    const { chain, focalId } = walkChain(persons, relationships, 'Mahendra Verma');
    expect(chain).toEqual(['p0', 'p1']);
    expect(focalId).toBe('p2');
  });

  test('matches the focal by substring (case-insensitive)', () => {
    const { persons, relationships } = chainOf(['Hariprasad', 'mahendra verma ji']);
    const { chain, focalId } = walkChain(persons, relationships, 'Mahendra Verma');
    expect(chain).toEqual(['p0']);
    expect(focalId).toBe('p1');
  });

  test('stops at a branch point when the focal name is absent', () => {
    const persons = ['A', 'B', 'C', 'D'].map((n, i) => ({ id: 'p' + i, name_en: n }));
    const relationships = [
      { parent_id: 'p0', child_id: 'p1' },
      { parent_id: 'p1', child_id: 'p2' },
      { parent_id: 'p1', child_id: 'p3' },
    ];
    const { chain, focalId } = walkChain(persons, relationships, 'Nobody');
    expect(chain).toEqual(['p0']);
    expect(focalId).toBe('p1');
  });

  test('empty graph yields no chain', () => {
    const { chain, focalId } = walkChain([], [], 'Mahendra Verma');
    expect(chain).toEqual([]);
    expect(focalId).toBeNull();
  });

  test('an explicit focal id wins over unrelated roots and stops below a branching ancestor', () => {
    const persons = ['stray', 'elder', 'branch', 'parent', 'focal', 'uncle'].map((id) => ({ id, name_en: id }));
    const relationships = [
      ['elder', 'branch'], ['branch', 'parent'], ['branch', 'uncle'], ['parent', 'focal'],
    ].map(([parent_id, child_id]) => ({ parent_id, child_id }));
    const { chain, focalId } = walkChain(persons, relationships, { focalPersonId: 'focal' });
    expect(focalId).toBe('focal');
    expect(chain).toEqual(['parent']);
  });

  test('terminates on cyclic data with and without a focal id', () => {
    const persons = ['a', 'b', 'c'].map((id) => ({ id, name_en: id }));
    const relationships = [['a', 'b'], ['b', 'c'], ['c', 'a']].map(([parent_id, child_id]) => ({ parent_id, child_id }));
    expect(walkChain(persons, relationships, { focalPersonId: 'c' }).chain).toEqual(['a', 'b']);
    expect(walkChain(persons, relationships, {}).chain).toEqual(['a', 'b', 'c']);
  });
});

describe('Phase E1: /api/v/:slug/lineage on pg-mem', () => {
  let cookie;
  let slugCounter = 0;

  const all = async (sql, params) => (await pool.query(sql, params)).rows;
  const one = async (sql, params) => (await all(sql, params))[0];

  function call(method, slug, { body, as = cookie } = {}) {
    let req = request(app)[method](`/api/v/${slug}/lineage`).set('Content-Type', 'application/json');
    if (as) req = req.set('Cookie', as);
    return body === undefined ? req : req.send(body);
  }
  const save = (slug, ancestors) => call('put', slug, { body: { ancestors } });

  // A village whose focal person has two children and no ancestors yet.
  async function createVillage() {
    slugCounter += 1;
    const slug = `lineage-${slugCounter}`;
    const tree = await one('INSERT INTO tree (slug) VALUES ($1) RETURNING *', [slug]);
    const [focal, son, daughter] = [
      await one('INSERT INTO person (tree_id, name_en) VALUES ($1, $2) RETURNING *', [tree.id, 'Focal']),
      await one('INSERT INTO person (tree_id, name_en) VALUES ($1, $2) RETURNING *', [tree.id, 'Son']),
      await one('INSERT INTO person (tree_id, name_en) VALUES ($1, $2) RETURNING *', [tree.id, 'Daughter']),
    ];
    for (const child of [son, daughter]) {
      await pool.query(
        'INSERT INTO relationship (tree_id, parent_id, child_id) VALUES ($1, $2, $3)', [tree.id, focal.id, child.id]
      );
    }
    await pool.query('UPDATE tree SET focal_person_id = $1 WHERE id = $2', [focal.id, tree.id]);
    return { slug, tree, focal, son, daughter };
  }

  // Links as readable "Parent>Child" strings.
  async function links(treeId) {
    const names = Object.fromEntries((await all('SELECT id, name_en FROM person WHERE tree_id = $1', [treeId]))
      .map((p) => [p.id, p.name_en]));
    return (await all('SELECT parent_id, child_id FROM relationship WHERE tree_id = $1', [treeId]))
      .map((r) => `${names[r.parent_id]}>${names[r.child_id]}`).sort();
  }

  beforeAll(async () => {
    await runMigrations(pool);
    const admin = await one(
      `INSERT INTO admin_user (username, password_hash, role) VALUES ('lineage_admin', 'x', 'super_admin') RETURNING *`
    );
    const { token } = await createSession(admin.id, { db: pool });
    cookie = `${getSessionCookieName()}=${token}`;
  });

  test('requires a village admin', async () => {
    const { slug } = await createVillage();
    expect((await call('get', slug, { as: null })).status).toBe(401);
    expect((await call('put', slug, { as: null, body: { ancestors: [] } })).status).toBe(401);
  });

  test('creates, reorders, edits, and drops ancestors without touching descendants', async () => {
    const { slug, tree, focal } = await createVillage();
    const created = await save(slug, [
      { name_en: 'Oldest', deceased: true, birth_year: 1860, death_year: 1920 },
      { name_en: 'Middle', deceased: true },
      { name_en: 'Youngest', deceased: true },
    ]);
    expect(created.status).toBe(200);
    expect(created.body.focal.id).toBe(focal.id);
    expect(await links(tree.id)).toEqual([
      'Focal>Daughter', 'Focal>Son', 'Middle>Youngest', 'Oldest>Middle', 'Youngest>Focal',
    ]);

    // Drop the middle, swap the other two, rename one, and add a new one.
    const [oldest, middle, youngest] = created.body.ancestors;
    const edited = await save(slug, [
      { id: youngest.id, name_en: 'Youngest Renamed' },
      { name_en: 'Newcomer' },
      { id: oldest.id, name_en: 'Oldest' },
    ]);
    expect(edited.status).toBe(200);
    expect(edited.body.ancestors.map((a) => a.name_en)).toEqual(['Youngest Renamed', 'Newcomer', 'Oldest']);
    expect(edited.body.ancestors[2]).toMatchObject({ id: oldest.id, birth_year: 1860, death_year: 1920 });
    expect(await all('SELECT id FROM person WHERE id = $1', [middle.id])).toEqual([]);
    expect(await links(tree.id)).toEqual([
      'Focal>Daughter', 'Focal>Son', 'Newcomer>Oldest', 'Oldest>Focal', 'Youngest Renamed>Newcomer',
    ]);

    const fetched = await call('get', slug);
    expect(fetched.body.ancestors.map((a) => a.id)).toEqual(edited.body.ancestors.map((a) => a.id));

    // An empty list clears the chain and keeps the family.
    expect((await save(slug, [])).body.ancestors).toEqual([]);
    expect(await links(tree.id)).toEqual(['Focal>Daughter', 'Focal>Son']);
  });

  test('records one attributed audit row per save with the before and after chains', async () => {
    const { slug, tree } = await createVillage();
    await save(slug, [{ name_en: 'First' }]);
    await save(slug, []);
    const rows = await all(
      `SELECT * FROM change_request WHERE tree_id = $1 AND entity = 'lineage'`, [tree.id]
    );
    expect(rows).toHaveLength(2);
    const names = (snapshot) => snapshot.ancestors.map((a) => a.name_en);
    expect(rows.map((r) => [names(r.before_snapshot), names(r.after_snapshot)])).toEqual(
      expect.arrayContaining([[[], ['First']], [['First'], []]])
    );
    expect(rows.every((r) => r.status === 'applied' && r.resolved_by)).toBe(true);
  });

  test('rejects invalid input without changing anything', async () => {
    const { slug, tree, son } = await createVillage();
    const existing = (await save(slug, [{ name_en: 'Elder' }])).body.ancestors[0];
    const before = await links(tree.id);
    const invalid = [
      [{ id: existing.id, name_en: 'Elder' }, { id: existing.id, name_en: 'Elder' }],
      [{ id: son.id, name_en: 'Son' }],
      [{ name_en: '   ' }],
      [{ name_en: 'Backwards', birth_year: 1950, death_year: 1900 }],
      [{ name_en: 'Unknown field', notes: 'x' }],
      Array.from({ length: 26 }, (_, i) => ({ name_en: `A${i}` })),
    ];
    for (const ancestors of invalid) {
      expect((await save(slug, ancestors)).status).toBe(400);
    }
    expect(await links(tree.id)).toEqual(before);
  });

  test('a village with no people has nothing to anchor a lineage to', async () => {
    const { slug } = await one(`INSERT INTO tree (slug) VALUES ('lineage-empty') RETURNING slug`);
    expect((await call('get', slug)).body).toEqual({ ancestors: [], focal: null });
    expect((await save(slug, [{ name_en: 'Nobody' }])).status).toBe(400);
  });
});

describe('credentials baseline (built-in crypto)', () => {
  test('hashes and verifies passwords with scrypt', async () => {
    const hash = await hashPassword('suryapur-demo-pass');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('suryapur-demo-pass', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
    expect(await verifyPassword('suryapur-demo-pass', 'malformed')).toBe(false);
  });

  test('signs and verifies tokens and rejects tampered tokens', () => {
    const token = signToken({ id: 'u1', username: 'admin' });
    const decoded = verifyToken(token);
    expect(decoded.id).toBe('u1');
    expect(decoded.username).toBe('admin');
    expect(verifyToken(token + 'x')).toBeNull();
    expect(verifyToken('not-a-token')).toBeNull();
    expect(verifyToken(null)).toBeNull();
  });
});
