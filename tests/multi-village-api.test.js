process.env.USE_MOCK_DB = '1';
process.env.SESSION_SECRET = 'phase-b3-test-session-secret-at-least-32-bytes-long';
process.env.BOOTSTRAP_TOKEN = 'bootstrap-secret-token-for-phase-b3-tests';
process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

const mockAnthropicCreate = jest.fn();
const MockAnthropic = jest.fn().mockImplementation(() => ({
  messages: { create: mockAnthropicCreate },
}));
jest.mock('@anthropic-ai/sdk', () => MockAnthropic);

const request = require('supertest');
const pool = require('../src/db/client');
const { runMigrations } = require('../src/db/migrate');
const app = require('../server');

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Sec-Fetch-Site': 'same-origin',
};

function apiPost(url, ip = '10.0.0.1') {
  return request(app)
    .post(url)
    .set(JSON_HEADERS)
    .set('X-Forwarded-For', ip);
}

function apiPatch(url, ip = '10.0.0.1') {
  return request(app)
    .patch(url)
    .set(JSON_HEADERS)
    .set('X-Forwarded-For', ip);
}

function apiPut(url, ip = '10.0.0.1') {
  return request(app)
    .put(url)
    .set(JSON_HEADERS)
    .set('X-Forwarded-For', ip);
}

function apiDelete(url, ip = '10.0.0.1') {
  return request(app)
    .delete(url)
    .set(JSON_HEADERS)
    .set('X-Forwarded-For', ip);
}

function extractCookies(res) {
  const raw = res.headers['set-cookie'] || [];
  return raw.map((c) => c.split(';')[0]).join('; ');
}

describe('Phase B3: Multi-Village API, Passcode Gate, Pagination & Super-Admin', () => {
  let superCookie = '';
  let amnaurAdminCookie = '';
  let suryapurAdminCookie = '';
  let amnaurTreeId = '';
  let suryapurTreeId = '';
  let amnaurAdminId = '';

  beforeAll(async () => {
    await runMigrations(pool);
  });

  beforeEach(() => {
    mockAnthropicCreate.mockReset();
  });

  test('page routing redirects / to /mock without listing villages and serves village/admin shells', async () => {
    const rootRes = await request(app).get('/');
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.location).toBe('/mock');

    const mockRes = await request(app).get('/mock');
    expect(mockRes.status).toBe(200);
    expect(mockRes.headers['content-type']).toMatch(/text\/html/);

    const mockAdminRes = await request(app).get('/mock/admin');
    expect(mockAdminRes.status).toBe(200);
    expect(mockAdminRes.headers['content-type']).toMatch(/text\/html/);

    const superAdminRes = await request(app).get('/admin');
    expect(superAdminRes.status).toBe(200);
    expect(superAdminRes.headers['content-type']).toMatch(/text\/html/);

    const villagePageRes = await request(app).get('/amnaur');
    expect(villagePageRes.status).toBe(200);
    expect(villagePageRes.headers['content-type']).toMatch(/text\/html/);

    const villageAdminPageRes = await request(app).get('/amnaur/admin');
    expect(villageAdminPageRes.status).toBe(200);
    expect(villageAdminPageRes.headers['content-type']).toMatch(/text\/html/);

    const healthRes = await request(app).get('/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body).toEqual({ status: 'ok' });
  });

  test('super-admin bootstrap, auth, village init, and village-admin assignment work end-to-end', async () => {
    const statusBefore = await request(app).get('/api/super/auth/status');
    expect(statusBefore.status).toBe(200);
    expect(statusBefore.body).toMatchObject({ authed: false, bootstrap_available: true });

    // Wrong bootstrap token rejected
    const badBoot = await apiPost('/api/super/auth/bootstrap', '10.0.1.1').send({
      username: 'chief_admin',
      password: 'SuperPassword123!',
      bootstrap_token: 'wrong-token',
    });
    expect(badBoot.status).toBe(403);

    // Valid bootstrap succeeds and sets session cookie
    const okBoot = await apiPost('/api/super/auth/bootstrap', '10.0.1.2').send({
      username: 'chief_admin',
      password: 'SuperPassword123!',
      bootstrap_token: process.env.BOOTSTRAP_TOKEN,
    });
    expect(okBoot.status).toBe(201);
    expect(okBoot.body).toMatchObject({ username: 'chief_admin', role: 'super_admin' });
    superCookie = extractCookies(okBoot);
    expect(superCookie).toContain('vanshavali_session=');

    // Second bootstrap blocked with 409
    const dupBoot = await apiPost('/api/super/auth/bootstrap', '10.0.1.3').send({
      username: 'second_chief',
      password: 'SuperPassword123!',
      bootstrap_token: process.env.BOOTSTRAP_TOKEN,
    });
    expect(dupBoot.status).toBe(409);

    // Reserved slug rejected with 400
    const badSlug = await apiPost('/api/super/villages', '10.0.1.4')
      .set('Cookie', superCookie)
      .send({ slug: 'admin', title_en: 'Reserved' });
    expect(badSlug.status).toBe(400);

    // Init two isolated villages: amnaur and suryapur
    const v1 = await apiPost('/api/super/villages', '10.0.1.4')
      .set('Cookie', superCookie)
      .send({ slug: 'amnaur', title_en: 'Amnaur Vanshavali', title_hi: 'अमनौर वंशावली' });
    expect(v1.status).toBe(201);
    expect(v1.body.village).toMatchObject({
      slug: 'amnaur',
      title_en: 'Amnaur Vanshavali',
      moderation_enabled: true,
      ancestor_strip_enabled: false,
    });
    amnaurTreeId = v1.body.village.id;

    const v2 = await apiPost('/api/super/villages', '10.0.1.4')
      .set('Cookie', superCookie)
      .send({ slug: 'suryapur', title_en: 'Suryapur Vanshavali', title_hi: 'सूर्यपुर वंशावली' });
    expect(v2.status).toBe(201);
    suryapurTreeId = v2.body.village.id;

    // Duplicate slug rejected with 409
    const dupV1 = await apiPost('/api/super/villages', '10.0.1.4')
      .set('Cookie', superCookie)
      .send({ slug: 'amnaur', title_en: 'Duplicate' });
    expect(dupV1.status).toBe(409);

    // List villages never leaks passcode_hash
    const listRes = await request(app)
      .get('/api/super/villages')
      .set('Cookie', superCookie);
    expect(listRes.status).toBe(200);
    expect(listRes.body.villages).toHaveLength(2);
    for (const v of listRes.body.villages) {
      expect(v).not.toHaveProperty('passcode_hash');
    }

    // Create village-scoped admins
    const a1 = await apiPost('/api/super/admins', '10.0.1.5')
      .set('Cookie', superCookie)
      .send({
        username: 'amnaur_admin',
        password: 'VillagePassword1!',
        role: 'village_admin',
        tree_ids: [amnaurTreeId],
      });
    expect(a1.status).toBe(201);
    amnaurAdminId = a1.body.admin.id;

    const a2 = await apiPost('/api/super/admins', '10.0.1.5')
      .set('Cookie', superCookie)
      .send({
        username: 'suryapur_admin',
        password: 'VillagePassword2!',
        role: 'village_admin',
        tree_ids: [suryapurTreeId],
      });
    expect(a2.status).toBe(201);

    // Login village admins at their respective village auth endpoints
    const loginA1 = await apiPost('/api/v/amnaur/auth/login', '10.0.1.6').send({
      username: 'amnaur_admin',
      password: 'VillagePassword1!',
    });
    expect(loginA1.status).toBe(200);
    amnaurAdminCookie = extractCookies(loginA1);

    const loginA2 = await apiPost('/api/v/suryapur/auth/login', '10.0.1.7').send({
      username: 'suryapur_admin',
      password: 'VillagePassword2!',
    });
    expect(loginA2.status).toBe(200);
    suryapurAdminCookie = extractCookies(loginA2);

    // amnaur_admin cannot login to /api/v/suryapur/auth/login or access super-admin routes
    const crossLogin = await apiPost('/api/v/suryapur/auth/login', '10.0.1.8').send({
      username: 'amnaur_admin',
      password: 'VillagePassword1!',
    });
    expect(crossLogin.status).toBe(403);

    const crossSuper = await request(app)
      .get('/api/super/villages')
      .set('Cookie', amnaurAdminCookie);
    expect(crossSuper.status).toBe(403);
  });

  test('resolveVillage rejects reserved/invalid/unknown slugs and scopes tree data per village', async () => {
    expect((await request(app).get('/api/v/admin/tree')).status).toBe(400);
    expect((await request(app).get('/api/v/nonexistent-village/tree')).status).toBe(404);

    // Auth status returns 200 (never 401 noise)
    const anonStatus = await request(app).get('/api/v/amnaur/auth/status');
    expect(anonStatus.status).toBe(200);
    expect(anonStatus.body).toMatchObject({ authed: false, is_village_admin: false });

    // Create distinct people in amnaur and suryapur as their respective village admins
    const pA = await apiPost('/api/v/amnaur/persons', '10.0.2.1')
      .set('Cookie', amnaurAdminCookie)
      .send({ name_en: 'Devendra Singh', birth_year: 1940, deceased: true, death_year: 2010 });
    expect(pA.status).toBe(201);

    const pS = await apiPost('/api/v/suryapur/persons', '10.0.2.2')
      .set('Cookie', suryapurAdminCookie)
      .send({ name_en: 'Hariprasad Verma', birth_year: 1985, deceased: false });
    expect(pS.status).toBe(201);

    // Reading /api/v/amnaur/tree returns only amnaur persons and strict security headers
    const tA = await request(app).get('/api/v/amnaur/tree');
    expect(tA.status).toBe(200);
    expect(tA.headers['cache-control']).toBe('private, no-store');
    expect(tA.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(tA.body.tree.slug).toBe('amnaur');
    expect(tA.body.tree).not.toHaveProperty('passcode_hash');
    expect(tA.body.persons.map((p) => p.name_en)).toEqual(['Devendra Singh']);

    // Cross-village mutation by amnaur_admin on suryapur is forbidden (403)
    const crossSettings = await apiPatch('/api/v/suryapur/settings', '10.0.2.3')
      .set('Cookie', amnaurAdminCookie)
      .send({ moderation_enabled: false });
    expect(crossSettings.status).toBe(403);

    // Cross-village person patch using suryapur person ID under amnaur returns 404
    const crossPerson = await apiPatch(`/api/v/amnaur/persons/${pS.body.id}`, '10.0.2.4')
      .set('Cookie', amnaurAdminCookie)
      .send({ name_en: 'Hijacked' });
    expect(crossPerson.status).toBe(404);
  });

  test('View & Edit passcode gates hide village title, unlock via cookie, revoke via passcode_version, and let village admins bypass', async () => {
    // Enabling require_for_view before setting a passcode fails with 400
    const badPolicy = await apiPut('/api/v/amnaur/settings/passcode', '10.0.3.1')
      .set('Cookie', amnaurAdminCookie)
      .send({ require_for_view: true });
    expect(badPolicy.status).toBe(400);

    // Set passcode with View + Edit protection enabled
    const setPass = await apiPut('/api/v/amnaur/settings/passcode', '10.0.3.1')
      .set('Cookie', amnaurAdminCookie)
      .send({ passcode: 'Family#2026', require_for_view: true, require_for_edit: true });
    expect(setPass.status).toBe(200);
    expect(setPass.body.passcode).toMatchObject({
      has_passcode: true,
      require_for_view: true,
      require_for_edit: true,
    });
    expect(setPass.body.passcode).not.toHaveProperty('passcode_hash');

    // Unauthenticated gate returns generic "Protected Vanshavali" and hides village title
    const gateLocked = await request(app).get('/api/v/amnaur/gate');
    expect(gateLocked.status).toBe(200);
    expect(gateLocked.body).toMatchObject({
      locked: 'view',
      label: 'Protected Vanshavali',
      view_unlocked: false,
      edit_unlocked: false,
    });
    expect(gateLocked.body).not.toHaveProperty('title_en');
    expect(JSON.stringify(gateLocked.body)).not.toContain('Amnaur');

    // Tree and /changes/applied are blocked with 401 when view-locked
    expect((await request(app).get('/api/v/amnaur/tree')).status).toBe(401);
    expect((await request(app).get('/api/v/amnaur/changes/applied')).status).toBe(401);

    // Village admin for amnaur bypasses view gate automatically; suryapur admin does NOT!
    const adminBypass = await request(app)
      .get('/api/v/amnaur/tree')
      .set('Cookie', amnaurAdminCookie);
    expect(adminBypass.status).toBe(200);

    const otherAdminBlocked = await request(app)
      .get('/api/v/amnaur/tree')
      .set('Cookie', suryapurAdminCookie);
    expect(otherAdminBlocked.status).toBe(401);

    // Wrong passcode rejected with 401
    const wrongUnlock = await apiPost('/api/v/amnaur/unlock', '10.0.3.2')
      .send({ passcode: 'WrongCode' });
    expect(wrongUnlock.status).toBe(401);

    // Correct passcode unlocks via village-scoped HttpOnly cookie
    const okUnlock = await apiPost('/api/v/amnaur/unlock', '10.0.3.2')
      .send({ passcode: 'Family#2026' });
    expect(okUnlock.status).toBe(200);
    expect(okUnlock.body).toMatchObject({ unlocked: true, view_unlocked: true, edit_unlocked: true });
    const rawSetCookie = (okUnlock.headers['set-cookie'] || [])[0] || '';
    expect(rawSetCookie).toContain('HttpOnly');
    expect(rawSetCookie).toContain('Path=/api/v/amnaur');
    const visitorCookie = extractCookies(okUnlock);

    const treeUnlocked = await request(app)
      .get('/api/v/amnaur/tree')
      .set('Cookie', visitorCookie);
    expect(treeUnlocked.status).toBe(200);
    expect(treeUnlocked.body.tree.title_en).toBe('Amnaur Vanshavali');

    // Changing passcode increments passcode_version and immediately revokes visitorCookie!
    const rotate = await apiPut('/api/v/amnaur/settings/passcode', '10.0.3.3')
      .set('Cookie', amnaurAdminCookie)
      .send({ passcode: 'Rotated#2027', require_for_view: false, require_for_edit: true });
    expect(rotate.status).toBe(200);
    expect(rotate.body.passcode.passcode_version).toBeGreaterThan(setPass.body.passcode.passcode_version);

    // Now view is open (require_for_view = false), but edit is blocked for old visitorCookie
    const viewOpen = await request(app).get('/api/v/amnaur/tree');
    expect(viewOpen.status).toBe(200);

    const staleEdit = await apiPost('/api/v/amnaur/changes', '10.0.3.4')
      .set('Cookie', visitorCookie)
      .send({ op_type: 'create', entity: 'person', payload: { name_en: 'Blocked Visitor' } });
    expect(staleEdit.status).toBe(401);

    // Re-unlock with rotated passcode allows edit submission
    const newUnlock = await apiPost('/api/v/amnaur/unlock', '10.0.3.5')
      .send({ passcode: 'Rotated#2027' });
    expect(newUnlock.status).toBe(200);
    const freshVisitorCookie = extractCookies(newUnlock);

    const allowedEdit = await apiPost('/api/v/amnaur/changes', '10.0.3.6')
      .set('Cookie', freshVisitorCookie)
      .set('X-Client-Token', '11111111-1111-4111-8111-111111111111')
      .send({ op_type: 'create', entity: 'person', payload: { name_en: 'Allowed Visitor' } });
    expect(allowedEdit.status).toBe(201);

    // Clear passcode disables both gates cleanly
    const clearPass = await apiPut('/api/v/amnaur/settings/passcode', '10.0.3.7')
      .set('Cookie', amnaurAdminCookie)
      .send({ clear_passcode: true });
    expect(clearPass.status).toBe(200);
    expect(clearPass.body.passcode).toMatchObject({
      has_passcode: false,
      require_for_view: false,
      require_for_edit: false,
    });
  });

  test('changes pagination, approve/revert with Zod validation, no-op PATCH inside txn, and lineage validation', async () => {
    const clientToken = '22222222-2222-4222-8222-222222222222';
    // Queue 3 pending changes in suryapur
    const ids = [];
    for (const name of ['Child One', 'Child Two', 'Child Three']) {
      const r = await apiPost('/api/v/suryapur/changes', '10.0.4.1')
        .set('X-Client-Token', clientToken)
        .send({ op_type: 'create', entity: 'person', payload: { name_en: name } });
      expect(r.status).toBe(201);
      ids.push(r.body.id);
    }

    // Cursor pagination on admin GET /changes?status=pending&limit=2
    const page1 = await request(app)
      .get('/api/v/suryapur/changes?status=pending&limit=2')
      .set('Cookie', suryapurAdminCookie);
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.next_cursor).toBeTruthy();

    const page2 = await request(app)
      .get(`/api/v/suryapur/changes?status=pending&limit=2&cursor=${encodeURIComponent(page1.body.next_cursor)}`)
      .set('Cookie', suryapurAdminCookie);
    expect(page2.status).toBe(200);
    expect(page2.body.items).toHaveLength(1);
    expect(page2.body.next_cursor).toBeNull();

    // Limit > 200 rejected by Zod
    const badLimit = await request(app)
      .get('/api/v/suryapur/changes?limit=201')
      .set('Cookie', suryapurAdminCookie);
    expect(badLimit.status).toBe(400);

    // Admin approve with invalid edited payload rejected by Zod
    const badApprove = await apiPost(`/api/v/suryapur/changes/${ids[0]}/approve`, '10.0.4.2')
      .set('Cookie', suryapurAdminCookie)
      .send({ payload: { name_en: 'Bad Years', birth_year: 1990, death_year: 1980 } });
    expect(badApprove.status).toBe(400);

    // Admin approve valid edited payload succeeds; double approve returns 409
    const okApprove = await apiPost(`/api/v/suryapur/changes/${ids[0]}/approve`, '10.0.4.2')
      .set('Cookie', suryapurAdminCookie)
      .send({ payload: { name_en: 'Child One Approved' } });
    expect(okApprove.status).toBe(200);

    const doubleApprove = await apiPost(`/api/v/suryapur/changes/${ids[0]}/approve`, '10.0.4.2')
      .set('Cookie', suryapurAdminCookie)
      .send({});
    expect(doubleApprove.status).toBe(409);

    // Public paginated /changes/applied works and redacts living years
    const appliedPage = await request(app).get('/api/v/suryapur/changes/applied?limit=1');
    expect(appliedPage.status).toBe(200);
    expect(appliedPage.body.items).toHaveLength(1);
    expect(appliedPage.body.next_cursor).toBeTruthy();

    // Public GET /changes/mine with X-Client-Token
    const mineRes = await request(app)
      .get('/api/v/suryapur/changes/mine')
      .set('X-Client-Token', clientToken);
    expect(mineRes.status).toBe(200);
    expect(mineRes.body.items).toHaveLength(3);

    // No-op PATCH /persons/:id produces no extra audit row
    const treeRes = await request(app).get('/api/v/suryapur/tree').set('Cookie', suryapurAdminCookie);
    const hariprasad = treeRes.body.persons.find((p) => p.name_en === 'Hariprasad Verma');
    const beforeCount = (await pool.query(
      `SELECT COUNT(*) AS c FROM change_request WHERE tree_id = $1`,
      [suryapurTreeId]
    )).rows[0].c;

    const noopPatch = await apiPatch(`/api/v/suryapur/persons/${hariprasad.id}`, '10.0.4.3')
      .set('Cookie', suryapurAdminCookie)
      .send({ name_en: 'Hariprasad Verma' });
    expect(noopPatch.status).toBe(200);

    const afterCount = (await pool.query(
      `SELECT COUNT(*) AS c FROM change_request WHERE tree_id = $1`,
      [suryapurTreeId]
    )).rows[0].c;
    expect(afterCount).toBe(beforeCount);

    // Non-admin flipping deceased on living person rejected with 403
    const flipRes = await apiPatch(`/api/v/suryapur/persons/${hariprasad.id}`, '10.0.4.4')
      .send({ deceased: true });
    expect(flipRes.status).toBe(403);

    // Lineage reconcile: set focal_person_id, create 2 ancestors, reject duplicate IDs and non-chain IDs
    await apiPatch('/api/v/suryapur/settings', '10.0.4.5')
      .set('Cookie', suryapurAdminCookie)
      .send({ focal_person_id: hariprasad.id, ancestor_strip_enabled: true });

    const putLin = await apiPut('/api/v/suryapur/lineage', '10.0.4.5')
      .set('Cookie', suryapurAdminCookie)
      .send({
        ancestors: [
          { name_en: 'Ancestor One', deceased: true, birth_year: 1880, death_year: 1945 },
          { name_en: 'Ancestor Two', deceased: true, birth_year: 1910, death_year: 1975 },
        ],
      });
    expect(putLin.status).toBe(200);
    expect(putLin.body.ancestors).toHaveLength(2);
    expect(putLin.body.focal.id).toBe(hariprasad.id);

    // Duplicate ancestor id rejected with 400
    const dupId = putLin.body.ancestors[0].id;
    const dupLin = await apiPut('/api/v/suryapur/lineage', '10.0.4.5')
      .set('Cookie', suryapurAdminCookie)
      .send({
        ancestors: [
          { id: dupId, name_en: 'Ancestor One' },
          { id: dupId, name_en: 'Ancestor One Copy' },
        ],
      });
    expect(dupLin.status).toBe(400);

    // Non-chain id (focal person or another person) rejected with 400
    const nonChainLin = await apiPut('/api/v/suryapur/lineage', '10.0.4.5')
      .set('Cookie', suryapurAdminCookie)
      .send({
        ancestors: [{ id: hariprasad.id, name_en: 'Hariprasad Verma' }],
      });
    expect(nonChainLin.status).toBe(400);
  });

  test('transliterate requires edit access, uses singleton client + cache, and returns generic error on failure', async () => {
    // Enable edit passcode on suryapur
    await apiPut('/api/v/suryapur/settings/passcode', '10.0.5.1')
      .set('Cookie', suryapurAdminCookie)
      .send({ passcode: 'EditOnly#1', require_for_view: false, require_for_edit: true });

    // Unauthenticated visitor blocked from transliterate when edit-locked
    const blocked = await apiPost('/api/v/suryapur/transliterate', '10.0.5.2')
      .send({ text: 'Aarav' });
    expect(blocked.status).toBe(401);

    // Admin bypasses edit lock; first call hits singleton Anthropic client, second hits normalized cache
    mockAnthropicCreate.mockResolvedValueOnce({
      content: [{ type: 'text', text: '["आरव", "आराव"]' }],
    });

    const first = await apiPost('/api/v/suryapur/transliterate', '10.0.5.3')
      .set('Cookie', suryapurAdminCookie)
      .send({ text: '  Aarav  ' });
    expect(first.status).toBe(200);
    expect(first.body.options).toEqual(['आरव', 'आराव']);

    const cached = await apiPost('/api/v/suryapur/transliterate', '10.0.5.3')
      .set('Cookie', suryapurAdminCookie)
      .send({ text: 'aarav' });
    expect(cached.status).toBe(200);
    expect(cached.body.options).toEqual(['आरव', 'आराव']);
    expect(mockAnthropicCreate).toHaveBeenCalledTimes(1);
    expect(MockAnthropic).toHaveBeenCalledTimes(1);

    // Upstream failure returns generic error without leaking internals
    mockAnthropicCreate.mockRejectedValueOnce(new Error('Anthropic key sk-ant-secret invalid'));
    const failRes = await apiPost('/api/v/suryapur/transliterate', '10.0.5.4')
      .set('Cookie', suryapurAdminCookie)
      .send({ text: 'Vikram' });
    expect(failRes.status).toBe(503);
    expect(failRes.body).toEqual({ error: 'Transliteration service unavailable' });
  });

  test('disabling a village admin immediately revokes active sessions', async () => {
    const beforeDisable = await request(app)
      .get('/api/v/amnaur/auth/me')
      .set('Cookie', amnaurAdminCookie);
    expect(beforeDisable.status).toBe(200);

    const disableRes = await apiPatch(`/api/super/admins/${amnaurAdminId}`, '10.0.6.1')
      .set('Cookie', superCookie)
      .send({ is_active: false });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.admin.is_active).toBe(false);

    // Previously issued session cookie is immediately invalidated
    const afterDisable = await request(app)
      .get('/api/v/amnaur/auth/me')
      .set('Cookie', amnaurAdminCookie);
    expect(afterDisable.status).toBe(401);
  });

  test('deleting a village admin ends their session, keeps history, and frees the username', async () => {
    const account = { username: 'lost_admin', password: 'LostPass123!' };
    const create = () => apiPost('/api/super/admins', '10.0.6.2')
      .set('Cookie', superCookie)
      .send({ ...account, tree_ids: [suryapurTreeId] });
    const adminId = (await create()).body.admin.id;
    const login = await apiPost('/api/v/suryapur/auth/login', '10.0.6.3').send(account);
    const cookie = extractCookies(login);
    const person = await apiPost('/api/v/suryapur/persons', '10.0.6.3').set('Cookie', cookie).send({ name_en: 'Kept Person' });
    expect(person.status).toBe(201);

    const url = `/api/super/admins/${adminId}`;
    expect((await apiDelete(url, '10.0.6.4')).status).toBe(401);
    expect((await apiDelete(url, '10.0.6.4').set('Cookie', cookie)).status).toBe(403);

    const deleted = await apiDelete(url, '10.0.6.4').set('Cookie', superCookie);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ deleted: adminId });

    const me = await request(app).get('/api/v/suryapur/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(401);
    const { rows } = await pool.query('SELECT * FROM change_request WHERE target_id = $1', [person.body.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].resolved_by).toBeNull();
    expect((await pool.query('SELECT * FROM village_admin WHERE admin_user_id = $1', [adminId])).rows).toEqual([]);

    expect((await apiDelete(url, '10.0.6.4').set('Cookie', superCookie)).status).toBe(404);
    const again = await create();
    expect(again.status).toBe(201);
    await apiDelete(`/api/super/admins/${again.body.admin.id}`, '10.0.6.4').set('Cookie', superCookie);
  });

  test('super-admin accounts cannot be deleted', async () => {
    const { rows } = await pool.query("SELECT id FROM admin_user WHERE role = 'super_admin'");
    const res = await apiDelete(`/api/super/admins/${rows[0].id}`, '10.0.6.5').set('Cookie', superCookie);
    expect(res.status).toBe(400);
    expect((await apiDelete('/api/super/admins/not-an-id', '10.0.6.5').set('Cookie', superCookie)).status).toBe(400);
    expect((await pool.query('SELECT id FROM admin_user WHERE id = $1', [rows[0].id])).rows).toHaveLength(1);
  });

  test('PATCH /tree, relationships cycle/delete, revert endpoint, and reconcileLineage advisory lock work cleanly', async () => {
    const { reconcileLineage } = require('../src/routes/lineage');

    // Admin PATCH /tree updates village title and logs history
    const patchTree = await apiPatch('/api/v/suryapur/tree', '10.0.7.1')
      .set('Cookie', suryapurAdminCookie)
      .send({ title_en: 'Suryapur Updated' });
    expect(patchTree.status).toBe(200);
    expect(patchTree.body.tree.title_en).toBe('Suryapur Updated');

    // Create two persons, link them, reject reverse cycle, delete relationship
    const p1 = await apiPost('/api/v/suryapur/persons', '10.0.7.2')
      .set('Cookie', suryapurAdminCookie)
      .send({ name_en: 'Rel Parent' });
    const p2 = await apiPost('/api/v/suryapur/persons', '10.0.7.2')
      .set('Cookie', suryapurAdminCookie)
      .send({ name_en: 'Rel Child' });
    expect(p1.status).toBe(201);
    expect(p2.status).toBe(201);

    const rel = await apiPost('/api/v/suryapur/relationships', '10.0.7.3')
      .set('Cookie', suryapurAdminCookie)
      .send({ parent_id: p1.body.id, child_id: p2.body.id });
    expect(rel.status).toBe(201);

    const cycleRel = await apiPost('/api/v/suryapur/relationships', '10.0.7.3')
      .set('Cookie', suryapurAdminCookie)
      .send({ parent_id: p2.body.id, child_id: p1.body.id });
    expect(cycleRel.status).toBe(400);

    const delRel = await apiDelete(`/api/v/suryapur/relationships/${rel.body.id}`, '10.0.7.3')
      .set('Cookie', suryapurAdminCookie);
    expect(delRel.status).toBe(200);

    // Revert an applied change via POST /changes/:id/revert
    const appliedList = await request(app)
      .get('/api/v/suryapur/changes?status=applied&limit=5')
      .set('Cookie', suryapurAdminCookie);
    const treeUpdateChange = appliedList.body.items.find((c) => c.entity === 'tree');
    expect(treeUpdateChange).toBeDefined();
    expect(treeUpdateChange.resolved_by_username).toBe('suryapur_admin');

    const revertRes = await apiPost(`/api/v/suryapur/changes/${treeUpdateChange.id}/revert`, '10.0.7.4')
      .set('Cookie', suryapurAdminCookie)
      .send({});
    expect(revertRes.status).toBe(200);
    expect(revertRes.body.status).toBe('reverted');

    // Non-mock Postgres client acquires pg_advisory_xact_lock in reconcileLineage
    const sqlLog = [];
    const fakePg = {
      isMockPool: false,
      query: jest.fn(async (sql) => {
        sqlLog.push(sql);
        return { rows: [] };
      }),
    };
    await expect(reconcileLineage(fakePg, suryapurTreeId, [])).rejects.toThrow(/No focal person/i);
    expect(sqlLog[0]).toMatch(/pg_advisory_xact_lock/i);
  });
});
