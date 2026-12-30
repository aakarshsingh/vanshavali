// Phase E1: village passcode View/Edit gates, signed cookies, and revocation.

process.env.USE_MOCK_DB = '1';
process.env.SESSION_SECRET = 'phase-e1-passcode-test-secret-at-least-32-bytes-long';

const request = require('supertest');
const pool = require('../src/db/client');
const { runMigrations } = require('../src/db/migrate');
const { createSession, getSessionCookieName } = require('../src/services/sessions');
const {
  signGateToken,
  verifyGateToken,
  loadGatePolicy,
  updatePasscodePolicy,
} = require('../src/services/passcode');
const app = require('../server');

const PASSCODE = 'Family#2026';
const TITLE = 'Secret Village Title';
const PERSON = 'Secret Person';

const one = async (sql, params) => (await pool.query(sql, params)).rows[0];

let ipCounter = 0;
function call(method, url, { cookie, body, ip } = {}) {
  ipCounter += 1; // a fresh IP per call keeps the rate limiters out of the way
  let req = request(app)[method](`/api/v/${url}`)
    .set('Content-Type', 'application/json')
    .set('X-Forwarded-For', ip || `10.2.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`);
  if (cookie) req = req.set('Cookie', cookie);
  return body === undefined ? req : req.send(body);
}

const firstCookie = (res) => res.headers['set-cookie'][0].split(';')[0];

let villageCounter = 0;
async function createVillage(policy) {
  villageCounter += 1;
  const slug = `gated-${villageCounter}`;
  const tree = await one('INSERT INTO tree (slug, title_en) VALUES ($1, $2) RETURNING *', [slug, TITLE]);
  const person = await one('INSERT INTO person (tree_id, name_en) VALUES ($1, $2) RETURNING *', [tree.id, PERSON]);
  if (policy) await updatePasscodePolicy(tree.id, { passcode: PASSCODE, ...policy });
  return { slug, tree, person };
}

async function createAdmin(username, role, treeId) {
  const admin = await one(
    `INSERT INTO admin_user (username, password_hash, role) VALUES ($1, 'x', $2) RETURNING *`,
    [username, role]
  );
  if (treeId) await pool.query('INSERT INTO village_admin (tree_id, admin_user_id) VALUES ($1, $2)', [treeId, admin.id]);
  const { token } = await createSession(admin.id, { db: pool });
  return { admin, cookie: `${getSessionCookieName()}=${token}` };
}

const VIEW_PATHS = ['tree', 'settings', 'changes/applied', 'changes/mine?token=44444444-4444-4444-8444-444444444444'];

function editRequests(personId) {
  return [
    ['post', 'persons', { name_en: 'New' }],
    ['patch', `persons/${personId}`, { name_en: 'Renamed' }],
    ['delete', `persons/${personId}`],
    ['post', 'relationships', { parent_id: personId, child_id: '55555555-5555-4555-8555-555555555555' }],
    ['delete', 'relationships/55555555-5555-4555-8555-555555555555'],
    ['patch', 'tree', { title_en: 'Renamed' }],
    ['post', 'changes', { op_type: 'create', entity: 'person', payload: { name_en: 'New' } }],
    ['post', 'transliterate', { text: 'Asha' }],
  ];
}

beforeAll(async () => {
  await runMigrations(pool);
});

describe('Phase E1: signed gate token', () => {
  const env = { SESSION_SECRET: 'token-secret-one-that-is-at-least-32-bytes-long' };
  const claim = { treeId: 'tree-a', version: 3 };

  test('verifies only for the same village, passcode version, and secret', () => {
    const token = signGateToken(claim, env);
    expect(verifyGateToken(token, claim, env)).toBe(true);
    expect(verifyGateToken(token, { ...claim, treeId: 'tree-b' }, env)).toBe(false);
    expect(verifyGateToken(token, { ...claim, version: 4 }, env)).toBe(false);
    expect(verifyGateToken(token, claim, { SESSION_SECRET: 'token-secret-two-that-is-at-least-32-bytes-long' })).toBe(false);
  });

  test('rejects expired, tampered, and malformed tokens', () => {
    expect(verifyGateToken(signGateToken(claim, env, -1), claim, env)).toBe(false);

    const [prefix, , signature] = signGateToken(claim, env).split('.');
    const forgedBody = Buffer.from(JSON.stringify({ tid: 'tree-a', v: 3, exp: 9999999999 })).toString('base64url');
    expect(verifyGateToken(`${prefix}.${forgedBody}.${signature}`, claim, env)).toBe(false);

    for (const bad of [undefined, null, '', 'abc', 'vp1.a', 'vp2.a.b', 'vp1.a.b', { toString: () => 'vp1.a.b' }]) {
      expect(verifyGateToken(bad, claim, env)).toBe(false);
    }
  });
});

describe('Phase E1: View and Edit gates', () => {
  test('a new village has both gates off', async () => {
    const { slug, tree } = await createVillage();
    expect(await loadGatePolicy(tree.id)).toMatchObject({ hasPasscode: false, requireForView: false, requireForEdit: false });
    expect((await call('get', `${slug}/tree`)).status).toBe(200);
    expect((await call('post', `${slug}/persons`, { body: { name_en: 'Open' } })).status).toBe(202);
    // With no passcode set there is nothing to unlock.
    expect((await call('post', `${slug}/unlock`, { body: { passcode: 'anything' } })).status).toBe(401);
  });

  test('the View gate blocks every read and write and never reveals the village', async () => {
    const { slug, person } = await createVillage({ require_for_view: true });
    const requests = [...VIEW_PATHS.map((p) => ['get', p]), ...editRequests(person.id)];
    for (const [method, path, body] of requests) {
      const res = await call(method, `${slug}/${path}`, { body });
      expect([method, path, res.status]).toEqual([method, path, 401]);
      expect(res.body).toMatchObject({ locked: 'view', label: 'Protected Vanshavali' });
      expect(res.text).not.toContain(TITLE);
      expect(res.text).not.toContain(PERSON);
    }
    const gate = await call('get', `${slug}/gate`);
    expect(gate.body).toMatchObject({ locked: 'view', view_unlocked: false });
    expect(gate.text).not.toContain(TITLE);
  });

  test('the Edit gate blocks every write but leaves reading open', async () => {
    const { slug, person, tree } = await createVillage({ require_for_edit: true });
    for (const path of VIEW_PATHS) {
      expect([path, (await call('get', `${slug}/${path}`)).status]).toEqual([path, 200]);
    }
    for (const [method, path, body] of editRequests(person.id)) {
      const res = await call(method, `${slug}/${path}`, { body });
      expect([method, path, res.status, res.body.locked]).toEqual([method, path, 401, 'edit']);
    }
    const queued = await pool.query('SELECT id FROM change_request WHERE tree_id = $1', [tree.id]);
    expect(queued.rows).toEqual([]);
  });

  test('unlocking opens both gates and locking again removes the cookie', async () => {
    const { slug } = await createVillage({ require_for_view: true, require_for_edit: true });
    expect((await call('post', `${slug}/unlock`, { body: { passcode: 'Wrong#2026' } })).status).toBe(401);

    const unlocked = await call('post', `${slug}/unlock`, { body: { passcode: PASSCODE } });
    expect(unlocked.status).toBe(200);
    expect(unlocked.text).not.toContain(PASSCODE);
    expect(unlocked.headers['set-cookie'][0]).toMatch(/HttpOnly/);
    expect(unlocked.headers['set-cookie'][0]).toMatch(/SameSite=Strict/);

    const cookie = firstCookie(unlocked);
    expect((await call('get', `${slug}/tree`, { cookie })).status).toBe(200);
    expect((await call('post', `${slug}/persons`, { cookie, body: { name_en: 'Guest' } })).status).toBe(202);

    const locked = await call('post', `${slug}/lock`, { cookie, body: {} });
    expect(locked.headers['set-cookie'][0]).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  test('repeated wrong passcodes from one address are throttled per village', async () => {
    const { slug } = await createVillage({ require_for_view: true });
    const neighbour = await createVillage({ require_for_view: true });
    const ip = '10.99.0.1';
    for (let i = 0; i < 10; i++) {
      expect((await call('post', `${slug}/unlock`, { ip, body: { passcode: 'guess' } })).status).toBe(401);
    }
    expect((await call('post', `${slug}/unlock`, { ip, body: { passcode: PASSCODE } })).status).toBe(429);
    expect((await call('post', `${neighbour.slug}/unlock`, { ip, body: { passcode: PASSCODE } })).status).toBe(200);
  });
});

describe('Phase E1: revocation through passcode_version', () => {
  async function unlockedVillage() {
    const village = await createVillage({ require_for_view: true, require_for_edit: true });
    const cookie = firstCookie(await call('post', `${village.slug}/unlock`, { body: { passcode: PASSCODE } }));
    const canView = async () => (await call('get', `${village.slug}/tree`, { cookie })).status === 200;
    return { ...village, cookie, canView };
  }

  test('changing the passcode revokes old cookies, even if the same passcode is set again', async () => {
    const { tree, canView } = await unlockedVillage();
    expect(await canView()).toBe(true);
    const updated = await updatePasscodePolicy(tree.id, { passcode: PASSCODE });
    expect(updated).toMatchObject({ passcode_version: 3, revoked_sessions: true, require_for_view: true });
    expect(await canView()).toBe(false);
  });

  test('toggling a gate alone keeps existing visitors signed in', async () => {
    const { tree, canView } = await unlockedVillage();
    const updated = await updatePasscodePolicy(tree.id, { require_for_edit: false });
    expect(updated).toMatchObject({ passcode_version: 2, revoked_sessions: false });
    expect(await canView()).toBe(true);
  });

  test('a cookie from before a clear stays invalid after a new passcode is set', async () => {
    const { tree, slug, canView } = await unlockedVillage();
    await updatePasscodePolicy(tree.id, { clear_passcode: true });
    expect((await call('get', `${slug}/tree`)).status).toBe(200);
    await updatePasscodePolicy(tree.id, { passcode: PASSCODE, require_for_view: true });
    expect(await canView()).toBe(false);
  });

  test('a rejected policy change leaves the stored policy untouched', async () => {
    const { tree } = await createVillage();
    await expect(updatePasscodePolicy(tree.id, { require_for_view: true })).rejects.toMatchObject({ status: 400 });
    expect(await loadGatePolicy(tree.id)).toMatchObject({ hasPasscode: false, requireForView: false, version: 1 });
  });
});

describe('Phase E1: admin bypass', () => {
  test('only this village\'s admins and super-admins skip the gates, and never after deactivation', async () => {
    const { slug, tree } = await createVillage({ require_for_view: true, require_for_edit: true });
    const outsiderVillage = await createVillage();
    const insider = await createAdmin('gate_insider', 'village_admin', tree.id);
    const superAdmin = await createAdmin('gate_super', 'super_admin');
    const outsider = await createAdmin('gate_outsider', 'village_admin', outsiderVillage.tree.id);
    const status = async (who) => (await call('get', `${slug}/tree`, { cookie: who.cookie })).status;

    expect([await status(insider), await status(superAdmin), await status(outsider)]).toEqual([200, 200, 401]);

    const settings = await call('get', `${slug}/settings`, { cookie: insider.cookie });
    expect(settings.body.passcode).toEqual({
      has_passcode: true, require_for_view: true, require_for_edit: true, passcode_version: 2,
    });
    expect(settings.text).not.toContain('scrypt$');

    await pool.query('UPDATE admin_user SET is_active = FALSE WHERE id = $1', [insider.admin.id]);
    expect(await status(insider)).toBe(401);
  });
});
