// Phase E1: cross-village isolation. An admin or visitor of one village
// (amnaur) must not be able to read or change another village (suryapur),
// neither through the other village's URL nor by passing its IDs to their own.

process.env.USE_MOCK_DB = '1';
process.env.SESSION_SECRET = 'phase-e1-tenant-isolation-secret-at-least-32-bytes';

const request = require('supertest');
const pool = require('../src/db/client');
const { runMigrations } = require('../src/db/migrate');
const { createSession, getSessionCookieName } = require('../src/services/sessions');
const { recordPending, recordApplied } = require('../src/services/changelog');
const { getGateCookieName, updatePasscodePolicy } = require('../src/services/passcode');
const app = require('../server');

const VISITOR_TOKEN = '33333333-3333-4333-8333-333333333333';
const SECRET_NAME = 'Hidden Neighbour';

const one = async (sql, params) => (await pool.query(sql, params)).rows[0];

let ipCounter = 0;
function call(method, url, { cookie, body, token } = {}) {
  ipCounter += 1; // a fresh IP per call keeps the rate limiters out of the way
  let req = request(app)[method](`/api/v/${url}`)
    .set('Content-Type', 'application/json')
    .set('X-Forwarded-For', `10.1.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`);
  if (cookie) req = req.set('Cookie', cookie);
  if (token) req = req.set('X-Client-Token', token);
  return body === undefined ? req : req.send(body);
}

async function seedVillage(slug, personName) {
  const tree = await one('INSERT INTO tree (slug, title_en) VALUES ($1, $2) RETURNING *', [slug, `${slug} title`]);
  const addPerson = (name) => one('INSERT INTO person (tree_id, name_en) VALUES ($1, $2) RETURNING *', [tree.id, name]);
  const parent = await addPerson(personName);
  const child = await addPerson(`${personName} Child`);
  const loner = await addPerson(`${personName} Loner`);
  const rel = await one(
    'INSERT INTO relationship (tree_id, parent_id, child_id) VALUES ($1, $2, $3) RETURNING *',
    [tree.id, parent.id, child.id]
  );
  const pending = await recordPending(null, {
    tree_id: tree.id, op_type: 'update', entity: 'person', target_id: parent.id,
    payload: { name_en: `${personName} Edited` }, client_token: VISITOR_TOKEN,
  });
  const applied = await recordApplied(null, {
    tree_id: tree.id, op_type: 'update', entity: 'person', target_id: parent.id,
    before_snapshot: { name_en: 'Before' }, after_snapshot: { name_en: personName },
  });
  const admin = await one(
    `INSERT INTO admin_user (username, password_hash, role) VALUES ($1, 'x', 'village_admin') RETURNING *`,
    [`${slug}_admin`]
  );
  await pool.query('INSERT INTO village_admin (tree_id, admin_user_id) VALUES ($1, $2)', [tree.id, admin.id]);
  const { token } = await createSession(admin.id, { db: pool });
  return { tree, parent, child, loner, rel, pending, applied, cookie: `${getSessionCookieName()}=${token}` };
}

async function snapshotVillage(treeId) {
  const out = { tree: (await pool.query('SELECT * FROM tree WHERE id = $1', [treeId])).rows };
  for (const table of ['person', 'relationship', 'change_request', 'tree_passcode', 'village_admin']) {
    const { rows } = await pool.query(`SELECT * FROM ${table} WHERE tree_id = $1`, [treeId]);
    out[table] = rows.map((r) => JSON.stringify(r)).sort();
  }
  return JSON.stringify(out);
}

describe('Phase E1: cross-village isolation', () => {
  let home;
  let other;
  let otherBefore;

  beforeAll(async () => {
    await runMigrations(pool);
    home = await seedVillage('amnaur', 'Home Person');
    other = await seedVillage('suryapur', SECRET_NAME);
    otherBefore = await snapshotVillage(other.tree.id);
  });

  // Whatever a test attempted, the other village must be untouched.
  afterEach(async () => {
    expect(await snapshotVillage(other.tree.id)).toBe(otherBefore);
  });

  test('every admin endpoint of the other village returns 403 to this admin and 401 to a visitor', async () => {
    const endpoints = [
      ['get', 'changes'],
      ['get', 'lineage'],
      ['put', 'lineage', { ancestors: [] }],
      ['patch', 'settings', { moderation_enabled: false }],
      ['put', 'settings/passcode', { passcode: 'Takeover1', require_for_view: true }],
      ['post', `changes/${other.pending.id}/approve`, {}],
      ['post', `changes/${other.pending.id}/reject`, {}],
      ['post', `changes/${other.applied.id}/revert`, {}],
    ];
    for (const [method, path, body] of endpoints) {
      const asAdmin = await call(method, `suryapur/${path}`, { cookie: home.cookie, body });
      const asVisitor = await call(method, `suryapur/${path}`, { body });
      expect([path, asAdmin.status, asVisitor.status]).toEqual([path, 403, 401]);
      expect(asAdmin.text).not.toContain(SECRET_NAME);
    }
  });

  test('IDs from the other village are not found under this village, for admins and visitors alike', async () => {
    const attempts = [
      ['patch', `persons/${other.parent.id}`, { name_en: 'Hijacked' }],
      ['delete', `persons/${other.parent.id}`],
      ['patch', `persons/${home.loner.id}`, { parent_id: other.parent.id }, 'admin'],
      ['post', 'persons', { name_en: 'Grafted', parent_id: other.parent.id }, 'admin'],
      ['post', 'relationships', { parent_id: other.parent.id, child_id: home.loner.id }],
      ['post', 'relationships', { parent_id: home.loner.id, child_id: other.loner.id }],
      ['delete', `relationships/${other.rel.id}`],
      ['post', 'changes', { op_type: 'update', entity: 'person', target_id: other.parent.id, payload: { name_en: 'X' } }],
      ['post', 'changes', { op_type: 'delete', entity: 'person', target_id: other.parent.id }],
      ['post', 'changes', { op_type: 'delete', entity: 'relationship', target_id: other.rel.id }],
      ['post', `changes/${other.pending.id}/approve`, {}, 'admin'],
      ['post', `changes/${other.pending.id}/reject`, {}, 'admin'],
      ['post', `changes/${other.applied.id}/revert`, {}, 'admin'],
    ];
    for (const [method, path, body, only] of attempts) {
      const callers = only === 'admin' ? [home.cookie] : [home.cookie, undefined];
      for (const cookie of callers) {
        const res = await call(method, `amnaur/${path}`, { cookie, body });
        expect([method, path, Boolean(cookie), res.status]).toEqual([method, path, Boolean(cookie), 404]);
        expect(res.text).not.toContain(SECRET_NAME);
      }
    }
  });

  test('settings, tree and lineage writes reject people from the other village', async () => {
    const focal = { focal_person_id: other.parent.id };
    for (const path of ['settings', 'tree']) {
      expect((await call('patch', `amnaur/${path}`, { cookie: home.cookie, body: focal })).status).toBe(400);
    }
    const lineage = await call('put', 'amnaur/lineage', {
      cookie: home.cookie,
      body: { ancestors: [{ id: other.parent.id, name_en: 'Borrowed Ancestor' }] },
    });
    expect(lineage.status).toBe(400);
    expect((await one('SELECT focal_person_id FROM tree WHERE id = $1', [home.tree.id])).focal_person_id).toBeNull();
  });

  test('approving a tree edit cannot set a focal person from the other village', async () => {
    // Uses its own village so a failure here cannot affect the shared fixture.
    const mine = await seedVillage('madhopur', 'Local Person');
    const queued = await call('post', 'madhopur/changes', {
      cookie: mine.cookie,
      body: {
        op_type: 'update', entity: 'tree', target_id: mine.tree.id, payload: { focal_person_id: other.parent.id },
      },
    });
    // Rejecting it at submission or at approval are both acceptable.
    if (queued.status === 201) {
      const url = `madhopur/changes/${queued.body.id}/approve`;
      expect((await call('post', url, { cookie: mine.cookie, body: {} })).status).toBe(400);
    } else {
      expect(queued.status).toBe(400);
    }
    expect((await one('SELECT focal_person_id FROM tree WHERE id = $1', [mine.tree.id])).focal_person_id).toBeNull();
  });

  test('a queued change that references the other village fails on approval', async () => {
    const payloads = [
      { op_type: 'create', entity: 'person', payload: { name_en: 'Grafted', parent_id: other.parent.id } },
      { op_type: 'create', entity: 'relationship', payload: { parent_id: other.parent.id, child_id: home.loner.id } },
    ];
    for (const body of payloads) {
      const queued = await call('post', 'amnaur/changes', { body });
      expect(queued.status).toBe(201);
      const res = await call('post', `amnaur/changes/${queued.body.id}/approve`, { cookie: home.cookie, body: {} });
      expect(res.status).toBe(404);
      await pool.query('DELETE FROM change_request WHERE id = $1', [queued.body.id]); // still pending; keep the fixture clean
    }
    const links = (await pool.query('SELECT id FROM relationship WHERE tree_id = $1', [home.tree.id])).rows;
    expect(links.map((r) => r.id)).toEqual([home.rel.id]);
  });

  test('reads return only this village, including a shared browser token\'s submissions', async () => {
    const paths = ['tree', 'settings', 'gate', 'changes', 'changes?status=applied', 'changes/applied', 'changes/mine', 'lineage'];
    for (const path of paths) {
      const res = await call('get', `amnaur/${path}`, { cookie: home.cookie, token: VISITOR_TOKEN });
      expect([path, res.status]).toEqual([path, 200]);
      expect(res.text).not.toContain(SECRET_NAME);
      expect(res.text).not.toContain(other.tree.id);
      expect(res.text).not.toContain(other.parent.id);
    }
    const mine = await call('get', 'amnaur/changes/mine', { token: VISITOR_TOKEN });
    expect(mine.body.items.map((c) => c.id)).toEqual([home.pending.id]);
  });

  test('a passcode cookie from this village does not open a locked neighbour, even when renamed', async () => {
    // Uses its own two villages so the shared fixture stays unlocked.
    const [mine, theirs] = await Promise.all(['chandanpur', 'devgaon'].map((slug) => (
      one('INSERT INTO tree (slug, title_en) VALUES ($1, $1) RETURNING *', [slug])
    )));
    for (const tree of [mine, theirs]) {
      await updatePasscodePolicy(tree.id, { passcode: 'SamePass1', require_for_view: true, require_for_edit: true });
    }
    const unlocked = await call('post', 'chandanpur/unlock', { body: { passcode: 'SamePass1' } });
    expect(unlocked.status).toBe(200);
    const cookie = unlocked.headers['set-cookie'][0].split(';')[0];
    const renamed = `${getGateCookieName('devgaon')}=${cookie.slice(cookie.indexOf('=') + 1)}`;

    expect((await call('get', 'chandanpur/tree', { cookie })).status).toBe(200);
    for (const attempt of [cookie, renamed]) {
      expect((await call('get', 'devgaon/tree', { cookie: attempt })).status).toBe(401);
    }
  });
});
