const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const { createFreshMockPool } = require('../src/db/mock-pool');
const { runMigrations } = require('../src/db/migrate');

// Ensure deterministic test secret before requiring auth/session modules.
process.env.SESSION_SECRET = 'phase-b2-test-session-secret-at-least-32-bytes-long';

const {
  hashPassword,
  verifyPassword,
  verifyPasswordConstantTime,
  assertProductionSecret,
  generateOpaqueToken,
  hashSessionToken,
} = require('../src/auth/credentials');
const {
  createSession,
  lookupSession,
  revokeSessionByToken,
  revokeAllUserSessions,
  getSessionCookieName,
  getSessionCookieOptions,
} = require('../src/services/sessions');
const {
  createAttachAdmin,
  requireAdmin,
  requireSuperAdmin,
  createRequireVillageAdmin,
} = require('../src/middleware/auth');
const {
  applySecurityMiddleware,
  csrfProtection,
  apiCacheControl,
  securityHeaders,
} = require('../src/middleware/security');
const {
  createRateLimiter,
  pendingQueueGuard,
} = require('../src/middleware/rate-limit');
const {
  personCreateSchema,
  personUpdateSchema,
  relationshipCreateSchema,
  villageCreateSchema,
  changeCreateSchema,
  validateApprovePayload,
  clientTokenSchema,
  RESERVED_SLUGS,
} = require('../src/validation/schemas');
const { serializeTree, TREE_DIFF_ALLOWLIST } = require('../src/serializers/tree');
const { serializePerson } = require('../src/serializers/person');
const {
  pickPublicFields,
  assertPublicPersonWriteAllowed,
} = require('../src/lib/public-fields');
const {
  applyChange,
  withTransaction,
  wouldCreateCycle,
  approveChangeRequest,
  revertChangeRequest,
} = require('../src/services/mutations');
const {
  recordPending,
  recordApplied,
  recordLineageAudit,
  recordSettingsAudit,
  redactPublicHistoryEntry,
} = require('../src/services/changelog');
const { createSuperAdmin } = require('../scripts/create-superadmin');
const server = require('../server');

async function setupMigratedPool() {
  const pool = createFreshMockPool();
  await runMigrations(pool);
  return pool;
}

describe('Phase B2: credentials and production secret enforcement', () => {
  test('hashes and verifies passwords in constant time including nonexistent user dummy path', async () => {
    const hash = await hashPassword('Suryapur#2026');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('Suryapur#2026', hash)).toBe(true);
    expect(await verifyPassword('WrongPass#2026', hash)).toBe(false);
    expect(await verifyPasswordConstantTime('Suryapur#2026', hash)).toBe(true);
    expect(await verifyPasswordConstantTime('Suryapur#2026', null)).toBe(false);
    expect(await verifyPasswordConstantTime('Suryapur#2026', 'invalid-hash')).toBe(false);
  });

  test('fails fast in production when SESSION_SECRET is missing or under 32 bytes', () => {
    expect(() => assertProductionSecret({ NODE_ENV: 'production' })).toThrow(/SESSION_SECRET/i);
    expect(() => assertProductionSecret({ NODE_ENV: 'production', SESSION_SECRET: 'too-short-secret' })).toThrow(/32/);
    expect(() => assertProductionSecret({
      NODE_ENV: 'production',
      SESSION_SECRET: 'a-strong-production-secret-with-more-than-32-bytes',
    })).not.toThrow();
    expect(() => assertProductionSecret({ NODE_ENV: 'development' })).not.toThrow();
  });
});

describe('Phase B2: DB-backed admin sessions and RBAC middleware', () => {
  test('creates, looks up, and immediately revokes sessions and deactivated users', async () => {
    const pool = await setupMigratedPool();
    const hash = await hashPassword('SuperSecret99!');
    const admin = (await pool.query(
      `INSERT INTO admin_user (username, password_hash, role) VALUES ($1, $2, 'super_admin') RETURNING *`,
      ['chief_admin', hash]
    )).rows[0];

    const { token } = await createSession(admin.id, { db: pool });
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThanOrEqual(32);

    // Raw token must never be stored in DB.
    const stored = (await pool.query('SELECT token_hash FROM admin_session WHERE admin_user_id = $1', [admin.id])).rows[0];
    expect(stored.token_hash).toBe(hashSessionToken(token));
    expect(stored.token_hash).not.toBe(token);

    const active = await lookupSession(token, { db: pool });
    expect(active).toMatchObject({ id: admin.id, username: 'chief_admin', role: 'super_admin' });

    // Revoking by token immediately invalidates session.
    await revokeSessionByToken(token, { db: pool });
    expect(await lookupSession(token, { db: pool })).toBeNull();

    // Multiple sessions revoked all at once when disabling account.
    const s1 = await createSession(admin.id, { db: pool });
    const s2 = await createSession(admin.id, { db: pool });
    expect(await lookupSession(s1.token, { db: pool })).not.toBeNull();
    expect(await lookupSession(s2.token, { db: pool })).not.toBeNull();

    await revokeAllUserSessions(admin.id, { db: pool });
    expect(await lookupSession(s1.token, { db: pool })).toBeNull();
    expect(await lookupSession(s2.token, { db: pool })).toBeNull();

    // Deactivated admin cannot authenticate even with an unrevoked session row.
    const s3 = await createSession(admin.id, { db: pool });
    await pool.query('UPDATE admin_user SET is_active = FALSE WHERE id = $1', [admin.id]);
    expect(await lookupSession(s3.token, { db: pool })).toBeNull();
  });

  test('cookie options enforce HttpOnly, SameSite=Strict, and __Host- + Secure in production', () => {
    expect(getSessionCookieName({ NODE_ENV: 'production' })).toBe('__Host-vanshavali_session');
    expect(getSessionCookieName({ NODE_ENV: 'development' })).toBe('vanshavali_session');
    expect(getSessionCookieOptions({ NODE_ENV: 'production' })).toMatchObject({
      httpOnly: true,
      sameSite: 'strict',
      secure: true,
      path: '/',
    });
  });

  test('enforces requireAdmin, requireSuperAdmin, and requireVillageAdmin tenant scoping', async () => {
    const pool = await setupMigratedPool();
    const t1 = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('suryapur', 'Suryapur') RETURNING *`)).rows[0];
    const t2 = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('chandanpur', 'Chandanpur') RETURNING *`)).rows[0];

    const hash = await hashPassword('AdminPass123!');
    const superUser = (await pool.query(
      `INSERT INTO admin_user (username, password_hash, role) VALUES ('super_u', $1, 'super_admin') RETURNING *`,
      [hash]
    )).rows[0];
    const villageUser = (await pool.query(
      `INSERT INTO admin_user (username, password_hash, role) VALUES ('village_u', $1, 'village_admin') RETURNING *`,
      [hash]
    )).rows[0];
    await pool.query('INSERT INTO village_admin (tree_id, admin_user_id) VALUES ($1, $2)', [t1.id, villageUser.id]);

    const superTok = (await createSession(superUser.id, { db: pool })).token;
    const villageTok = (await createSession(villageUser.id, { db: pool })).token;
    const cookieName = getSessionCookieName();

    const app = express();
    app.use(createRateLimiter({ windowMs: 60_000, limit: 100 }));
    app.use(cookieParser());
    app.use(createAttachAdmin(pool));
    app.get('/admin-only', requireAdmin, (req, res) => res.json({ user: req.admin.username }));
    app.get('/super-only', requireSuperAdmin, (req, res) => res.json({ user: req.admin.username }));
    app.get('/v/:slug', (req, res, next) => {
      req.tree = req.params.slug === 'suryapur' ? t1 : t2;
      next();
    }, createRequireVillageAdmin(pool), (req, res) => res.json({ tree: req.tree.slug }));

    // Unauthenticated
    expect((await request(app).get('/admin-only')).status).toBe(401);
    expect((await request(app).get('/super-only')).status).toBe(401);
    expect((await request(app).get('/v/suryapur')).status).toBe(401);

    // Village admin allowed on own village, forbidden on other village and super-only
    expect((await request(app).get('/v/suryapur').set('Cookie', `${cookieName}=${villageTok}`)).status).toBe(200);
    expect((await request(app).get('/v/chandanpur').set('Cookie', `${cookieName}=${villageTok}`)).status).toBe(403);
    expect((await request(app).get('/super-only').set('Cookie', `${cookieName}=${villageTok}`)).status).toBe(403);

    // Super admin allowed everywhere
    expect((await request(app).get('/super-only').set('Cookie', `${cookieName}=${superTok}`)).status).toBe(200);
    expect((await request(app).get('/v/chandanpur').set('Cookie', `${cookieName}=${superTok}`)).status).toBe(200);
  });
});

describe('Phase B2: security headers, cache-control, body limit, CSRF, and rate limiting', () => {
  test('sets strict CSP (no unsafe-inline), HSTS, nosniff, Referrer-Policy, and API cache headers', async () => {
    const app = express();
    applySecurityMiddleware(app);
    app.get('/api/ping', (req, res) => res.json({ ok: true }));
    app.post('/api/echo', (req, res) => res.json({ received: req.body }));

    const res = await request(app).get('/api/ping');
    expect(res.status).toBe(200);
    const csp = res.headers['content-security-policy'];
    expect(csp).toBeDefined();
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('same-origin');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=/);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['vary']).toContain('Cookie');

    // Enforces 16kb JSON body cap.
    const bigPayload = { data: 'x'.repeat(20 * 1024) };
    const overLimit = await request(app)
      .post('/api/echo')
      .set('Content-Type', 'application/json')
      .set('Sec-Fetch-Site', 'same-origin')
      .send(bigPayload);
    expect(overLimit.status).toBe(413);
  });

  test.each(['/mock', '/mock/admin'])('lets only me.aakarsh.app frame the demo page %s', async (path) => {
    const res = await request(server).get(path);
    expect(res.status).toBe(200);
    const csp = res.headers['content-security-policy'].split(';');
    expect(csp).toContain('frame-ancestors https://me.aakarsh.app');
    // X-Frame-Options cannot name one site, so it would block the lab too.
    expect(res.headers).not.toHaveProperty('x-frame-options');

    // Framing is the only difference from every other page.
    const family = await request(server).get('/suryapur');
    const familyCsp = family.headers['content-security-policy'].split(';');
    const withoutFraming = (list) => list.filter((d) => !d.startsWith('frame-ancestors'));
    expect(withoutFraming(csp)).toEqual(withoutFraming(familyCsp));
    for (const name of ['strict-transport-security', 'x-content-type-options', 'referrer-policy']) {
      expect(res.headers[name]).toBe(family.headers[name]);
    }
  });

  test.each([
    ['a family page', '/suryapur', 200],
    ['a family admin page', '/suryapur/admin', 200],
    ['the super-admin page', '/admin', 200],
    ['a family page with a demo query', '/suryapur?next=/mock', 200],
    ['a family whose name starts with mock', '/mockpur', 200],
    ['the HTML file behind every tree', '/index.html', 200],
    ['the HTML file behind every admin page', '/admin.html', 200],
    ['the home redirect', '/', 302],
    ['an unknown API address', '/api/mock', 404],
  ])('refuses to let any site frame %s', async (_name, path, status) => {
    const res = await request(server).get(path);
    expect(res.status).toBe(status);
    expect(res.headers['content-security-policy'].split(';')).toContain("frame-ancestors 'none'");
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  test('refuses to let any site frame an address below the demo', async () => {
    // Express's own 404 page replaces the CSP, so only X-Frame-Options is left.
    const res = await request(server).get('/mock/other');
    expect(res.status).toBe(404);
    expect(res.headers['content-security-policy']).not.toContain('me.aakarsh.app');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  test('blocks cross-site Sec-Fetch-Site, mismatched Origin, and non-JSON mutating API requests', async () => {
    const app = express();
    app.use(securityHeaders());
    app.use(express.json({ limit: '16kb' }));
    app.use('/api', apiCacheControl, csrfProtection);
    app.post('/api/mutate', (req, res) => res.json({ ok: true }));

    // Cross-site Sec-Fetch-Site blocked
    const crossSite = await request(app)
      .post('/api/mutate')
      .set('Content-Type', 'application/json')
      .set('Sec-Fetch-Site', 'cross-site')
      .send({ a: 1 });
    expect(crossSite.status).toBe(403);

    // Mismatched Origin blocked
    const badOrigin = await request(app)
      .post('/api/mutate')
      .set('Content-Type', 'application/json')
      .set('Origin', 'https://evil.example')
      .send({ a: 1 });
    expect(badOrigin.status).toBe(403);

    // Non-JSON Content-Type blocked (prevents HTML form CSRF)
    const formPost = await request(app)
      .post('/api/mutate')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('Sec-Fetch-Site', 'same-origin')
      .send('a=1');
    expect(formPost.status).toBe(415);

    // Same-origin JSON passes
    const ok = await request(app)
      .post('/api/mutate')
      .set('Content-Type', 'application/json')
      .set('Sec-Fetch-Site', 'same-origin')
      .send({ a: 1 });
    expect(ok.status).toBe(200);
  });

  test('rate limiter returns 429 after exceeding limit and pendingQueueGuard caps pending changes', async () => {
    const app = express();
    const tightLimiter = createRateLimiter({ windowMs: 60_000, limit: 2, message: 'Slow down' });
    app.get('/limited', tightLimiter, (req, res) => res.json({ ok: true }));

    expect((await request(app).get('/limited')).status).toBe(200);
    expect((await request(app).get('/limited')).status).toBe(200);
    const third = await request(app).get('/limited');
    expect(third.status).toBe(429);
    expect(third.body).toEqual({ error: 'Slow down' });

    // Pending queue guard per village / token
    const pool = await setupMigratedPool();
    const treeId = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('captest', 'Cap Test') RETURNING id`)).rows[0].id;
    const token = '11111111-1111-4111-8111-111111111111';
    await recordPending(pool, { tree_id: treeId, op_type: 'create', entity: 'person', payload: { name_en: 'A' }, client_token: token });
    await recordPending(pool, { tree_id: treeId, op_type: 'create', entity: 'person', payload: { name_en: 'B' }, client_token: token });

    const qApp = express();
    qApp.use(createRateLimiter({ windowMs: 60_000, limit: 100 }));
    qApp.use(express.json());
    qApp.post('/queue', (req, res, next) => { req.tree = { id: treeId }; next(); },
      pendingQueueGuard({ db: pool, maxPendingPerVillage: 10, maxPendingPerToken: 2 }),
      (req, res) => res.json({ ok: true })
    );

    const blocked = await request(qApp)
      .post('/queue')
      .set('X-Client-Token', token)
      .send({ op_type: 'create' });
    expect(blocked.status).toBe(429);
  });

  test('rate limits count each visitor, not the Railway edge node in front of them', async () => {
    const app = express();
    applySecurityMiddleware(app);
    app.use(createRateLimiter({ windowMs: 60_000, limit: 2 }));
    app.get('/', (req, res) => res.json({ ip: req.ip }));
    // Railway sends "visitor, edge" and drops any value the visitor supplied.
    const hit = (visitor, edge) => request(app).get('/').set('X-Forwarded-For', `${visitor}, ${edge}`);

    expect((await hit('203.0.113.7', '152.233.68.97')).body.ip).toBe('203.0.113.7');
    expect((await hit('203.0.113.7', '152.233.68.98')).status).toBe(200);
    expect((await hit('203.0.113.7', '152.233.15.120')).status).toBe(429);
    expect((await hit('203.0.113.8', '152.233.68.97')).status).toBe(200);
  });
});

describe('Phase B2: strict Zod schemas', () => {
  test('validates person bounds, year ordering, 32-bit sequence, UUID tokens, reserved slugs, and approve payloads', () => {
    // Valid person create
    const valid = personCreateSchema.safeParse({
      name_en: '  Hariprasad Verma  ',
      birth_year: 1920,
      death_year: 1995,
      deceased: true,
      sequence: 1,
    });
    expect(valid.success).toBe(true);
    expect(valid.data.name_en).toBe('Hariprasad Verma');

    // Rejects death_year < birth_year
    expect(personCreateSchema.safeParse({
      name_en: 'Bad Years',
      birth_year: 1980,
      death_year: 1970,
    }).success).toBe(false);

    // Rejects spouse_death_year < spouse_birth_year
    expect(personUpdateSchema.safeParse({
      spouse_birth_year: 1985,
      spouse_death_year: 1980,
    }).success).toBe(false);

    // Rejects 32-bit integer overflow in sequence
    expect(personUpdateSchema.safeParse({ sequence: 2147483648 }).success).toBe(false);

    // Rejects unknown fields (.strict())
    expect(personUpdateSchema.safeParse({ name_en: 'Valid', death_year_hidden: true }).success).toBe(false);

    // Rejects overly long name
    expect(personCreateSchema.safeParse({ name_en: 'A'.repeat(121) }).success).toBe(false);

    // Rejects self-loop relationship
    const id = '11111111-1111-4111-8111-111111111111';
    expect(relationshipCreateSchema.safeParse({ parent_id: id, child_id: id }).success).toBe(false);

    // Rejects non-UUID client token
    expect(clientTokenSchema.safeParse('not-a-uuid').success).toBe(false);
    expect(clientTokenSchema.safeParse(id).success).toBe(true);

    // Rejects reserved slugs
    for (const reserved of ['admin', 'mock', 'api', 'health', 'demo']) {
      expect(RESERVED_SLUGS.has(reserved)).toBe(true);
      expect(villageCreateSchema.safeParse({ slug: reserved, title_en: 'Test' }).success).toBe(false);
    }
    expect(villageCreateSchema.safeParse({ slug: 'amnaur', title_en: 'Amnaur Vanshavali' }).success).toBe(true);

    // Admin-edited approve payload validated strictly
    expect(validateApprovePayload('person', 'update', { name_en: 'Edited', birth_year: 1940, death_year: 1930 }).success).toBe(false);
    expect(validateApprovePayload('person', 'update', { name_en: 'Edited', birth_year: 1940, death_year: 2010 }).success).toBe(true);

    // Change create schema validates nested payload
    expect(changeCreateSchema.safeParse({
      op_type: 'create',
      entity: 'person',
      payload: { name_en: 'Devaki' },
    }).success).toBe(true);
  });
});

describe('Phase B2: privacy guards, allowlists, and live-status history redaction', () => {
  test('serializeTree never exposes passcode_hash or non-allowlisted columns', () => {
    const rawTree = {
      id: 't1',
      slug: 'suryapur',
      title_en: 'Suryapur',
      title_hi: 'सूर्यपुर',
      focal_person_id: null,
      ancestor_strip_enabled: false,
      ancestor_era_caption: null,
      moderation_enabled: true,
      show_years_deceased: false,
      show_birth_year_living: false,
      passcode_hash: 'scrypt$secret$hash',
      require_for_view: true,
      extra_internal: 'leak',
    };
    const pub = serializeTree(rawTree, { isAdmin: false });
    expect(pub).not.toHaveProperty('passcode_hash');
    expect(pub).not.toHaveProperty('require_for_view');
    expect(pub).not.toHaveProperty('extra_internal');
    expect(pub.slug).toBe('suryapur');
    expect(TREE_DIFF_ALLOWLIST).not.toContain('passcode_hash');
  });

  test('serializePerson public allowlist strips notes and unknown columns', () => {
    const pub = serializePerson({
      id: 'p1',
      name_en: 'Aarav',
      deceased: false,
      birth_year: 1990,
      notes: 'secret note',
      passcode_hash: 'leaked',
    }, { isAdmin: false, showYearsDeceased: true, showBirthYearLiving: false });
    expect(pub).not.toHaveProperty('notes');
    expect(pub).not.toHaveProperty('passcode_hash');
    expect(pub).not.toHaveProperty('birth_year');
  });

  test('blocks non-admin deceased/spouse_deceased flips and gates year writes on existing deceased state', () => {
    const livingPerson = { id: 'p1', deceased: false, spouse_deceased: false, birth_year: 1992 };
    const deceasedPerson = { id: 'p2', deceased: true, spouse_deceased: false, birth_year: 1930, death_year: 2005 };

    // Flipping living -> deceased throws 403
    expect(() => assertPublicPersonWriteAllowed({ deceased: true }, livingPerson)).toThrow();
    expect(() => assertPublicPersonWriteAllowed({ spouse_deceased: true }, livingPerson)).toThrow();
    // Flipping deceased -> living also rejected for non-admins
    expect(() => assertPublicPersonWriteAllowed({ deceased: false }, deceasedPerson)).toThrow();

    // pickPublicFields strips deceased flags and denies year edits for living person when showBirthYearLiving is off
    const pickedLiving = pickPublicFields(
      { name_en: 'Asha', deceased: true, birth_year: 1992, death_year: 2020, notes: 'x' },
      { allowDeceasedYears: true, allowLivingBirthYear: false, existingPerson: livingPerson }
    );
    expect(pickedLiving).toEqual({ name_en: 'Asha' });

    // For already-deceased person with showYearsDeceased ON, person years are allowed while living spouse years stay blocked
    const pickedDeceased = pickPublicFields(
      { name_en: 'Hariprasad', birth_year: 1928, death_year: 2005, spouse_birth_year: 1935, deceased: false },
      { allowDeceasedYears: true, allowLivingBirthYear: false, existingPerson: deceasedPerson }
    );
    expect(pickedDeceased).toEqual({ name_en: 'Hariprasad', birth_year: 1928, death_year: 2005 });
  });

  test('redacts historical person diffs against live deceased status and allowlists tree diffs', () => {
    // Historical update mistakenly marked a living person as deceased and changed birth_year/death_year.
    // Later corrected: livePerson.deceased is now FALSE.
    const row = {
      entity: 'person',
      op_type: 'update',
      before_snapshot: { id: 'p1', name_en: 'Rohan', deceased: true, birth_year: 1988, death_year: 2020, notes: 'old' },
      after_snapshot: { id: 'p1', name_en: 'Rohan Verma', deceased: true, birth_year: 1989, death_year: 2021, notes: 'new' },
    };
    const livePerson = { id: 'p1', name_en: 'Rohan Verma', deceased: false, spouse_deceased: false };

    const redacted = redactPublicHistoryEntry(row, {
      livePerson,
      showYearsDeceased: true,
      showBirthYearLiving: false,
    });
    expect(redacted.changed).toHaveProperty('name_en');
    expect(redacted.changed).not.toHaveProperty('birth_year');
    expect(redacted.changed).not.toHaveProperty('death_year');
    expect(redacted.changed).not.toHaveProperty('notes');

    // Tree history entry never leaks passcode_hash even if present in raw snapshot
    const treeRow = {
      entity: 'tree',
      op_type: 'update',
      before_snapshot: { title_en: 'Old', passcode_hash: 'h1' },
      after_snapshot: { title_en: 'New', passcode_hash: 'h2' },
    };
    const treeSummary = redactPublicHistoryEntry(treeRow, {});
    expect(treeSummary.changed).toEqual({ title_en: { from: 'Old', to: 'New' } });
  });
});

describe('Phase B2: data integrity — cycles, FOR UPDATE locking, field-level revert, delete-revert, and audit logs', () => {
  test('rejects self-loops and multi-hop cycles in pg-mem and executes WITH RECURSIVE on real Postgres clients', async () => {
    const pool = await setupMigratedPool();
    const treeId = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('cyc', 'Cycle Test') RETURNING id`)).rows[0].id;

    const a = (await withTransaction((c) => applyChange(c, { treeId, op_type: 'create', entity: 'person', payload: { name_en: 'A' } }), pool)).after.person;
    const b = (await withTransaction((c) => applyChange(c, { treeId, op_type: 'create', entity: 'person', payload: { name_en: 'B', parent_id: a.id } }), pool)).after.person;
    const d = (await withTransaction((c) => applyChange(c, { treeId, op_type: 'create', entity: 'person', payload: { name_en: 'C', parent_id: b.id } }), pool)).after.person;

    // Self-loop rejected
    await expect(
      withTransaction((c) => applyChange(c, {
        treeId, op_type: 'create', entity: 'relationship', payload: { parent_id: a.id, child_id: a.id },
      }), pool)
    ).rejects.toMatchObject({ code: 'CYCLE_DETECTED', status: 400 });

    // Multi-hop cycle C -> A rejected (since A -> B -> C exists)
    await expect(
      withTransaction((c) => applyChange(c, {
        treeId, op_type: 'create', entity: 'relationship', payload: { parent_id: d.id, child_id: a.id },
      }), pool)
    ).rejects.toMatchObject({ code: 'CYCLE_DETECTED', status: 400 });

    // Real Postgres path runs WITH RECURSIVE CTE
    const fakePgClient = {
      isMockPool: false,
      query: jest.fn(async () => ({ rows: [{ creates_cycle: true }] })),
    };
    expect(await wouldCreateCycle(fakePgClient, treeId, d.id, a.id)).toBe(true);
    expect(fakePgClient.query.mock.calls[0][0]).toMatch(/WITH RECURSIVE/i);
  });

  test('enforces FOR UPDATE locking on approve and rejects double-approve with 409', async () => {
    const pool = await setupMigratedPool();
    const treeId = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('lock', 'Lock Test') RETURNING id`)).rows[0].id;
    const hash = await hashPassword('AdminPass123!');
    const adminId = (await pool.query(
      `INSERT INTO admin_user (username, password_hash, role) VALUES ('mod1', $1, 'super_admin') RETURNING id`,
      [hash]
    )).rows[0].id;

    const pending = await recordPending(pool, {
      tree_id: treeId,
      op_type: 'create',
      entity: 'person',
      payload: { name_en: 'Queued Person' },
    });

    const first = await withTransaction(
      (c) => approveChangeRequest(c, { treeId, changeId: pending.id, adminId }),
      pool
    );
    expect(first.status).toBe('applied');

    // Second approve sees updated status and returns 409 CONFLICT
    await expect(
      withTransaction((c) => approveChangeRequest(c, { treeId, changeId: pending.id, adminId }), pool)
    ).rejects.toMatchObject({ status: 409 });
  });

  test('field-level inverse revert preserves unrelated later edits', async () => {
    const pool = await setupMigratedPool();
    const treeId = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('rev', 'Revert Test') RETURNING id`)).rows[0].id;
    const hash = await hashPassword('AdminPass123!');
    const adminId = (await pool.query(
      `INSERT INTO admin_user (username, password_hash, role) VALUES ('rev_admin', $1, 'super_admin') RETURNING id`,
      [hash]
    )).rows[0].id;

    const created = await withTransaction(
      (c) => applyChange(c, { treeId, op_type: 'create', entity: 'person', payload: { name_en: 'Original', spouse_en: 'Spouse A' } }),
      pool
    );
    const personId = created.after.person.id;

    // Change 1: updates name_en Original -> Renamed
    const cr1 = await withTransaction(async (c) => {
      const r = await applyChange(c, { treeId, op_type: 'update', entity: 'person', target_id: personId, payload: { name_en: 'Renamed' } });
      return recordApplied(c, {
        tree_id: treeId, op_type: 'update', entity: 'person', target_id: personId,
        payload: { name_en: 'Renamed' }, before_snapshot: r.before, after_snapshot: r.after, resolved_by: adminId,
      });
    }, pool);

    // Change 2: updates spouse_en Spouse A -> Spouse B
    await withTransaction(async (c) => {
      const r = await applyChange(c, { treeId, op_type: 'update', entity: 'person', target_id: personId, payload: { spouse_en: 'Spouse B' } });
      return recordApplied(c, {
        tree_id: treeId, op_type: 'update', entity: 'person', target_id: personId,
        payload: { spouse_en: 'Spouse B' }, before_snapshot: r.before, after_snapshot: r.after, resolved_by: adminId,
      });
    }, pool);

    // Revert Change 1: must restore name_en -> Original while KEEPING spouse_en -> Spouse B!
    await withTransaction(
      (c) => revertChangeRequest(c, { treeId, changeId: cr1.id, adminId }),
      pool
    );

    const live = (await pool.query('SELECT name_en, spouse_en FROM person WHERE id = $1', [personId])).rows[0];
    expect(live.name_en).toBe('Original');
    expect(live.spouse_en).toBe('Spouse B');

    // Second revert on same row is rejected with 409
    await expect(
      withTransaction((c) => revertChangeRequest(c, { treeId, changeId: cr1.id, adminId }), pool)
    ).rejects.toMatchObject({ status: 409 });
  });

  test('delete-revert gracefully skips dangling relationships when another endpoint was deleted', async () => {
    const pool = await setupMigratedPool();
    const treeId = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('delrev', 'DelRev') RETURNING id`)).rows[0].id;
    const hash = await hashPassword('AdminPass123!');
    const adminId = (await pool.query(
      `INSERT INTO admin_user (username, password_hash, role) VALUES ('del_admin', $1, 'super_admin') RETURNING id`,
      [hash]
    )).rows[0].id;

    const a = (await withTransaction((c) => applyChange(c, { treeId, op_type: 'create', entity: 'person', payload: { name_en: 'Parent A' } }), pool)).after.person;
    const b = (await withTransaction((c) => applyChange(c, { treeId, op_type: 'create', entity: 'person', payload: { name_en: 'Middle B', parent_id: a.id } }), pool)).after.person;
    const child = (await withTransaction((c) => applyChange(c, { treeId, op_type: 'create', entity: 'person', payload: { name_en: 'Child C', parent_id: b.id } }), pool)).after.person;

    // Delete Middle B (had edges A->B and B->C)
    const delB = await withTransaction(async (c) => {
      const r = await applyChange(c, { treeId, op_type: 'delete', entity: 'person', target_id: b.id });
      return recordApplied(c, {
        tree_id: treeId, op_type: 'delete', entity: 'person', target_id: b.id,
        before_snapshot: r.before, after_snapshot: null, resolved_by: adminId,
      });
    }, pool);

    // Also delete Parent A afterwards
    await withTransaction((c) => applyChange(c, { treeId, op_type: 'delete', entity: 'person', target_id: a.id }), pool);

    // Reverting Middle B's delete restores B and B->C without failing on missing Parent A
    const reverted = await withTransaction(
      (c) => revertChangeRequest(c, { treeId, changeId: delB.id, adminId }),
      pool
    );
    expect(reverted.status).toBe('reverted');
    expect(reverted.skippedRelationships).toHaveLength(1);

    const restoredB = (await pool.query('SELECT id, name_en FROM person WHERE id = $1', [b.id])).rows[0];
    expect(restoredB).toMatchObject({ id: b.id, name_en: 'Middle B' });
    const rels = (await pool.query('SELECT parent_id, child_id FROM relationship WHERE tree_id = $1', [treeId])).rows;
    expect(rels).toEqual([{ parent_id: b.id, child_id: child.id }]);
  });

  test('writes audit rows for lineage and settings changes', async () => {
    const pool = await setupMigratedPool();
    const treeId = (await pool.query(`INSERT INTO tree (slug, title_en) VALUES ('aud', 'Audit') RETURNING id`)).rows[0].id;
    const hash = await hashPassword('AdminPass123!');
    const adminId = (await pool.query(
      `INSERT INTO admin_user (username, password_hash, role) VALUES ('aud_admin', $1, 'super_admin') RETURNING id`,
      [hash]
    )).rows[0].id;

    const linRow = await recordLineageAudit(pool, {
      tree_id: treeId,
      before_chain: [{ id: 'a1', name_en: 'Ancestor 1' }],
      after_chain: [{ id: 'a1', name_en: 'Ancestor 1' }, { id: 'a2', name_en: 'Ancestor 2' }],
      resolved_by: adminId,
    });
    expect(linRow.entity).toBe('lineage');
    expect(linRow.status).toBe('applied');

    const setRow = await recordSettingsAudit(pool, {
      tree_id: treeId,
      before_settings: { moderation_enabled: true, passcode_hash: 'secret' },
      after_settings: { moderation_enabled: false, passcode_hash: 'secret2' },
      resolved_by: adminId,
    });
    expect(setRow.entity).toBe('settings');
    expect(setRow.before_snapshot).not.toHaveProperty('passcode_hash');
    expect(setRow.after_snapshot).not.toHaveProperty('passcode_hash');
  });
});

describe('Phase B2: create-superadmin CLI helper', () => {
  test('creates a super_admin with scrypt password hash and rejects duplicates or weak passwords', async () => {
    const pool = await setupMigratedPool();

    const created = await createSuperAdmin({
      username: 'root_admin',
      password: 'StrongPassword#2026',
      db: pool,
    });
    expect(created).toMatchObject({
      username: 'root_admin',
      role: 'super_admin',
      is_active: true,
    });

    const row = (await pool.query('SELECT password_hash FROM admin_user WHERE id = $1', [created.id])).rows[0];
    expect(await verifyPassword('StrongPassword#2026', row.password_hash)).toBe(true);

    // Duplicate username rejected
    await expect(createSuperAdmin({
      username: 'root_admin',
      password: 'AnotherStrongPassword#2026',
      db: pool,
    })).rejects.toThrow(/already exists/i);

    // Weak password rejected
    await expect(createSuperAdmin({
      username: 'second_admin',
      password: 'short',
      db: pool,
    })).rejects.toThrow();
  });
});
