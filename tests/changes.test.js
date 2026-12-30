// Phase E1: moderation queue, privacy guards, public history redaction, and
// revert behaviour through the HTTP API on pg-mem.

process.env.USE_MOCK_DB = '1';
process.env.SESSION_SECRET = 'phase-e1-changes-test-secret-at-least-32-bytes-long';

const request = require('supertest');
const pool = require('../src/db/client');
const { runMigrations } = require('../src/db/migrate');
const { createSession, getSessionCookieName } = require('../src/services/sessions');
const app = require('../server');

const all = async (sql, params) => (await pool.query(sql, params)).rows;
const one = async (sql, params) => (await all(sql, params))[0];

let adminCookie;
let ipCounter = 0;
let slugCounter = 0;

beforeAll(async () => {
  await runMigrations(pool);
  const admin = await one(
    `INSERT INTO admin_user (username, password_hash, role) VALUES ('changes_admin', 'x', 'super_admin') RETURNING *`
  );
  const { token } = await createSession(admin.id, { db: pool });
  adminCookie = `${getSessionCookieName()}=${token}`;
});

// A village with helpers for acting on it as a visitor or as its admin.
async function createVillage(settings = {}) {
  slugCounter += 1;
  const slug = `changes-${slugCounter}`;
  const tree = await one(
    `INSERT INTO tree (slug, moderation_enabled, show_years_deceased, show_birth_year_living)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [slug, settings.moderation !== false, settings.yearsDeceased === true, settings.birthYearLiving === true]
  );
  const send = (cookie) => (method, path, body) => {
    ipCounter += 1; // a fresh IP per call keeps the rate limiters out of the way
    let req = request(app)[method](`/api/v/${slug}/${path}`)
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', `10.3.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`);
    if (cookie) req = req.set('Cookie', cookie);
    return body === undefined ? req : req.send(body);
  };
  const visitor = send(null);
  const admin = send(adminCookie);
  return {
    tree,
    visitor,
    admin,
    addPerson: async (body) => (await admin('post', 'persons', body)).body,
    person: (id) => one('SELECT * FROM person WHERE id = $1', [id]),
    status: async (id) => (await one('SELECT status FROM change_request WHERE id = $1', [id])).status,
    links: () => all('SELECT parent_id, child_id FROM relationship WHERE tree_id = $1', [tree.id]),
    submit: async (body) => (await visitor('post', 'changes', body)).body.id,
    approve: (id, body = {}) => admin('post', `changes/${id}/approve`, body),
    revert: (id) => admin('post', `changes/${id}/revert`, {}),
    publicHistory: async () => (await visitor('get', 'changes/applied')).body.items,
    latest: (entity, opType) => one(
      `SELECT id FROM change_request WHERE tree_id = $1 AND entity = $2 AND op_type = $3
        ORDER BY resolved_at DESC LIMIT 1`,
      [tree.id, entity, opType]
    ),
  };
}

describe('Phase E1: moderation queue', () => {
  test('a visitor edit stays invisible until approved, then applies', async () => {
    const v = await createVillage();
    const asha = await v.addPerson({ name_en: 'Asha' });
    const queued = await v.visitor('patch', `persons/${asha.id}`, { name_en: 'Asha Verma' });
    expect(queued.status).toBe(202);
    expect((await v.person(asha.id)).name_en).toBe('Asha');

    expect((await v.approve(queued.body.id)).status).toBe(200);
    expect((await v.person(asha.id)).name_en).toBe('Asha Verma');
  });

  test('resubmitting unchanged values queues nothing', async () => {
    const v = await createVillage();
    const asha = await v.addPerson({ name_en: 'Asha' });
    const res = await v.visitor('post', 'changes', {
      op_type: 'update', entity: 'person', target_id: asha.id, payload: { name_en: ' Asha ', name_hi: '' },
    });
    expect(res.body).toEqual({ status: 'noop' });
    expect(await all(`SELECT id FROM change_request WHERE tree_id = $1 AND status = 'pending'`, [v.tree.id])).toEqual([]);
  });

  test('each change moves through one valid path; every other transition returns 409', async () => {
    const v = await createVillage();
    const create = () => v.submit({ op_type: 'create', entity: 'person', payload: { name_en: 'Someone' } });
    const reject = (id) => v.admin('post', `changes/${id}/reject`, {});

    const rejected = await create();
    expect((await v.revert(rejected)).status).toBe(409);
    expect((await reject(rejected)).status).toBe(200);
    expect([(await v.approve(rejected)).status, (await reject(rejected)).status]).toEqual([409, 409]);

    const applied = await create();
    expect((await v.approve(applied)).status).toBe(200);
    expect([(await v.approve(applied)).status, (await reject(applied)).status]).toEqual([409, 409]);
    expect((await v.revert(applied)).status).toBe(200);
    expect([(await v.revert(applied)).status, (await v.approve(applied)).status]).toEqual([409, 409]);

    expect(await all('SELECT id FROM person WHERE tree_id = $1', [v.tree.id])).toEqual([]);
  });

  test('an approval that no longer applies fails and stays pending', async () => {
    const v = await createVillage();
    const [a, b] = [await v.addPerson({ name_en: 'A' }), await v.addPerson({ name_en: 'B' })];
    const deletion = await v.submit({ op_type: 'delete', entity: 'person', target_id: b.id });
    const linkBA = await v.submit({ op_type: 'create', entity: 'relationship', payload: { parent_id: b.id, child_id: a.id } });
    await v.admin('post', 'relationships', { parent_id: a.id, child_id: b.id });

    expect((await v.approve(linkBA)).status).toBe(400);
    await v.admin('delete', `persons/${b.id}`);
    expect((await v.approve(deletion)).status).toBe(404);
    expect([await v.status(linkBA), await v.status(deletion)]).toEqual(['pending', 'pending']);
  });

  test('an admin re-parent into a descendant is refused and keeps the old parent', async () => {
    const v = await createVillage();
    const a = await v.addPerson({ name_en: 'A' });
    const b = await v.addPerson({ name_en: 'B', parent_id: a.id });
    const c = await v.addPerson({ name_en: 'C', parent_id: b.id });
    expect((await v.admin('patch', `persons/${b.id}`, { parent_id: c.id })).status).toBe(400);
    expect(await v.links()).toEqual(expect.arrayContaining([
      { parent_id: a.id, child_id: b.id }, { parent_id: b.id, child_id: c.id },
    ]));

    expect((await v.admin('patch', `persons/${c.id}`, { parent_id: a.id })).status).toBe(200);
    expect(await v.links()).toContainEqual({ parent_id: a.id, child_id: c.id });
    expect(await v.links()).toHaveLength(2);
  });
});

describe('Phase E1: living-person privacy on writes', () => {
  test.each([['moderated', true], ['unmoderated', false]])(
    'a visitor cannot mark a living person or spouse deceased (%s)',
    async (_label, moderation) => {
      const v = await createVillage({ moderation, yearsDeceased: true });
      const living = await v.addPerson({ name_en: 'Asha', birth_year: 1990, spouse_en: 'Vikram', spouse_birth_year: 1988 });
      for (const payload of [{ deceased: true }, { spouse_deceased: true }]) {
        const direct = await v.visitor('patch', `persons/${living.id}`, payload);
        const queued = await v.visitor('post', 'changes', {
          op_type: 'update', entity: 'person', target_id: living.id, payload,
        });
        expect([direct.status, queued.status]).toEqual([403, 403]);
      }
      const [seen] = (await v.visitor('get', 'tree')).body.persons;
      expect(seen).toMatchObject({ name_en: 'Asha', deceased: false, spouse_deceased: false });
      expect(seen).not.toHaveProperty('birth_year');
      expect(seen).not.toHaveProperty('spouse_birth_year');
    }
  );

  test('private fields a visitor sends are dropped, not stored or queued', async () => {
    const v = await createVillage({ yearsDeceased: true });
    const living = await v.addPerson({ name_en: 'Asha', birth_year: 1990 });
    const res = await v.visitor('patch', `persons/${living.id}`, {
      name_en: 'Asha V', birth_year: 1970, death_year: 2020, notes: 'gossip', sequence: 9,
    });
    const { payload } = await one('SELECT payload FROM change_request WHERE id = $1', [res.body.id]);
    expect(payload).toEqual({ name_en: 'Asha V' });
  });
});

describe('Phase E1: public history redaction follows live status', () => {
  const YEARS = /:(1988|2020)[,}]/; // JSON numbers only, so digits inside a UUID never match

  test('hides private notes and living years from edits', async () => {
    const v = await createVillage();
    const p = await v.addPerson({ name_en: 'Rohan', birth_year: 1980 });
    await v.admin('patch', `persons/${p.id}`, { name_en: 'Rohan V', birth_year: 1988, notes: 'private-note' });
    const text = JSON.stringify(await v.publicHistory());
    expect(text).toContain('Rohan V');
    expect(text).not.toMatch(YEARS);
    expect(text).not.toContain('private-note');
    expect(text).not.toContain('changes_admin');
  });

  test('years recorded while someone was wrongly marked deceased disappear once corrected (direct entry)', async () => {
    const v = await createVillage({ yearsDeceased: true });
    const p = await v.addPerson({ name_en: 'Rohan', deceased: true, birth_year: 1988, death_year: 2020 });
    expect(JSON.stringify(await v.publicHistory())).toMatch(YEARS);
    await v.admin('patch', `persons/${p.id}`, { deceased: false, death_year: null });
    expect(JSON.stringify(await v.publicHistory())).not.toMatch(YEARS);
  });

  test.each([
    ['', false],
    [' that named someone else as its target', true],
  ])('the same holds when the person was added by an approved submission%s', async (_label, misdirect) => {
    const v = await createVillage({ yearsDeceased: true });
    const elder = await v.addPerson({ name_en: 'Elder', deceased: true });
    const id = await v.submit({
      op_type: 'create',
      entity: 'person',
      target_id: misdirect ? elder.id : undefined,
      payload: { name_en: 'Rohan', deceased: true, birth_year: 1988, death_year: 2020 },
    });
    await v.approve(id);
    const p = await one(`SELECT id FROM person WHERE tree_id = $1 AND name_en = 'Rohan'`, [v.tree.id]);
    await v.admin('patch', `persons/${p.id}`, { deceased: false, death_year: null });
    expect(JSON.stringify(await v.publicHistory())).not.toMatch(YEARS);
  });

  test('the same holds for ancestors saved through the lineage editor', async () => {
    const v = await createVillage({ yearsDeceased: true });
    const focal = await v.addPerson({ name_en: 'Focal' });
    await v.admin('patch', 'settings', { focal_person_id: focal.id });
    const saved = await v.admin('put', 'lineage', {
      ancestors: [{ name_en: 'Rohan', deceased: true, birth_year: 1988, death_year: 2020 }],
    });
    await v.admin('patch', `persons/${saved.body.ancestors[0].id}`, { deceased: false, death_year: null });
    expect(JSON.stringify(await v.publicHistory())).not.toMatch(YEARS);
  });

  test('settings history exposes only allowlisted fields', async () => {
    const v = await createVillage();
    await v.admin('put', 'settings/passcode', { passcode: 'Family#2026' });
    await v.admin('patch', 'settings', { show_years_deceased: true });
    const settings = (await v.publicHistory()).filter((e) => e.entity === 'settings');
    expect(settings).toHaveLength(1);
    expect(settings[0].summary.changed).toEqual({ show_years_deceased: { from: false, to: true } });
  });
});

describe('Phase E1: revert', () => {
  test('restores only the fields that change touched, keeping later edits', async () => {
    const v = await createVillage();
    const p = await v.addPerson({ name_en: 'Asha', notes: 'n1' });
    await v.admin('patch', `persons/${p.id}`, { name_en: 'Asha V', name_hi: 'आशा' });
    const first = await v.latest('person', 'update');
    await v.admin('patch', `persons/${p.id}`, { notes: 'n2', spouse_en: 'Vikram' });

    expect((await v.revert(first.id)).status).toBe(200);
    expect(await v.person(p.id)).toMatchObject({ name_en: 'Asha', name_hi: null, notes: 'n2', spouse_en: 'Vikram' });
  });

  test('reverting a deletion restores the person, private fields, and surviving links', async () => {
    const v = await createVillage();
    const parent = await v.addPerson({ name_en: 'Parent' });
    const middle = await v.addPerson({ name_en: 'Middle', parent_id: parent.id, notes: 'keep me', birth_year: 1950 });
    const [child, lost] = [
      await v.addPerson({ name_en: 'Child', parent_id: middle.id }),
      await v.addPerson({ name_en: 'Lost', parent_id: middle.id }),
    ];
    await v.admin('delete', `persons/${middle.id}`);
    const deletion = await v.latest('person', 'delete');
    await v.admin('delete', `persons/${lost.id}`);

    const res = await v.revert(deletion.id);
    expect(res.status).toBe(200);
    expect(res.body.skipped_relationships).toEqual([{ id: expect.any(String), reason: 'missing_endpoint' }]);
    expect(await v.person(middle.id)).toMatchObject({ id: middle.id, notes: 'keep me', birth_year: 1950 });
    const links = await v.links();
    expect(links).toHaveLength(2);
    expect(links).toEqual(expect.arrayContaining([
      { parent_id: parent.id, child_id: middle.id }, { parent_id: middle.id, child_id: child.id },
    ]));
  });

  test('reverting a removed link skips it when it would now form a cycle', async () => {
    const v = await createVillage();
    const a = await v.addPerson({ name_en: 'A' });
    const b = await v.addPerson({ name_en: 'B' });
    const rel = await v.admin('post', 'relationships', { parent_id: a.id, child_id: b.id });
    await v.admin('delete', `relationships/${rel.body.id}`);
    const deletion = await v.latest('relationship', 'delete');
    await v.admin('post', 'relationships', { parent_id: b.id, child_id: a.id });

    const res = await v.revert(deletion.id);
    expect(res.body.skipped_relationships).toEqual([{ id: rel.body.id, reason: 'cycle' }]);
    expect(await v.links()).toEqual([{ parent_id: b.id, child_id: a.id }]);
  });
});
