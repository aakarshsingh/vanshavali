// Phase E4: one-time import of a legacy single-tree database into one village.
// Both databases are in-memory and all data is fictional.

const { newDb, DataType } = require('pg-mem');
const { randomUUID } = require('crypto');
const { runMigrations } = require('../src/db/migrate');
const { verifyPassword, hashPassword } = require('../src/auth/credentials');
const { redactPublicHistoryEntry } = require('../src/services/changelog');
const { approveChangeRequest, revertChangeRequest } = require('../src/services/mutations');
const { walkChain } = require('../src/routes/lineage');
const { importLegacyTree, parseOptions, findLoop } = require('../scripts/import-legacy-tree');

const LEGACY_DDL = `
  CREATE TABLE tree (
    id UUID PRIMARY KEY, title_en TEXT NOT NULL, title_hi TEXT,
    created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ,
    moderation_enabled BOOLEAN NOT NULL DEFAULT FALSE, show_birth_year BOOLEAN NOT NULL DEFAULT FALSE,
    show_years_deceased BOOLEAN NOT NULL DEFAULT FALSE, show_birth_year_living BOOLEAN NOT NULL DEFAULT FALSE
  );
  CREATE TABLE person (
    id UUID PRIMARY KEY, tree_id UUID NOT NULL, name_en TEXT NOT NULL, name_hi TEXT,
    birth_year INTEGER, death_year INTEGER, spouse_en TEXT, spouse_hi TEXT, gender TEXT, notes TEXT,
    x_pos FLOAT, y_pos FLOAT, spouse_birth_year INTEGER, spouse_death_year INTEGER, spouse_gender TEXT,
    deceased BOOLEAN, spouse_deceased BOOLEAN, sequence INTEGER,
    death_year_hidden BOOLEAN NOT NULL DEFAULT FALSE, spouse_death_year_hidden BOOLEAN NOT NULL DEFAULT FALSE
  );
  CREATE TABLE relationship (id UUID PRIMARY KEY, tree_id UUID NOT NULL, parent_id UUID NOT NULL, child_id UUID NOT NULL);
  CREATE TABLE admin_user (id UUID PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ);
  CREATE TABLE change_request (
    id UUID PRIMARY KEY, tree_id UUID, op_type TEXT NOT NULL, entity TEXT NOT NULL, target_id UUID,
    payload JSONB, before_snapshot JSONB, after_snapshot JSONB, status TEXT NOT NULL, submitter_note TEXT,
    client_token TEXT, resolved_by UUID, submitted_at TIMESTAMPTZ, resolved_at TIMESTAMPTZ
  );`;

const LEGACY_HASH = '$2b$10$fictionalfictionalfictionalfictionalfictionalfictional';
const OPTIONS = {
  slug: 'suryapur', focalName: 'Harinarayan Verma', eraCaption: '1850 – 1930', apply: true,
};

// pg-mem ignores ROLLBACK, so the wrapper restores the data as PostgreSQL would.
function createPool() {
  const db = newDb();
  db.public.registerFunction({
    name: 'gen_random_uuid', returns: DataType.uuid, impure: true, implementation: () => randomUUID(),
  });
  const inner = new (db.adapters.createPg().Pool)();
  const log = [];
  return {
    isMockPool: true,
    log,
    query: (sql, params) => inner.query(sql, params),
    async connect() {
      const client = await inner.connect();
      let backup = null;
      return {
        isMockPool: true,
        release: () => client.release(),
        async query(sql, params) {
          log.push(sql.trim());
          if (/^\s*BEGIN/i.test(sql)) { backup = db.backup(); return { rows: [] }; }
          if (/^\s*ROLLBACK/i.test(sql)) { if (backup) backup.restore(); backup = null; return { rows: [] }; }
          return client.query(sql, params);
        },
      };
    },
  };
}

async function insert(pool, table, row) {
  const cols = Object.keys(row);
  const vals = cols.map((c) => (
    row[c] && typeof row[c] === 'object' && !(row[c] instanceof Date) ? JSON.stringify(row[c]) : row[c]
  ));
  await pool.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
  return row;
}

const rowsOf = async (pool, table) => (await pool.query(`SELECT * FROM ${table}`)).rows;
const byId = (rows, id) => rows.find((r) => r.id === id);

let source;
let target;
let ids;

async function seedLegacy(pool) {
  const treeId = randomUUID();
  const [root, focal, son, daughter] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const [admin, second] = [randomUUID(), randomUUID()];
  const at = (day) => new Date(Date.UTC(2026, 4, day, 9, 30, 15, 123));

  await insert(pool, 'tree', {
    id: treeId, title_en: 'Suryapur Lineage', title_hi: 'वंशावली', created_at: at(1), updated_at: at(2),
    moderation_enabled: true, show_years_deceased: true, show_birth_year_living: false,
  });
  await insert(pool, 'admin_user', { id: admin, username: 'asha', password_hash: LEGACY_HASH, created_at: at(1) });
  await insert(pool, 'admin_user', { id: second, username: 'vikram', password_hash: LEGACY_HASH, created_at: at(1) });

  const person = (id, name_en, extra) => insert(pool, 'person', { id, tree_id: treeId, name_en, x_pos: 1.5, y_pos: 2, ...extra });
  await person(root, 'Devnarayan Verma', { name_hi: 'देवनारायण', birth_year: 1850, death_year: 1911, deceased: true, gender: 'M' });
  await person(focal, 'Harinarayan Verma', { deceased: true, spouse_en: 'Kamla', spouse_gender: 'F', spouse_deceased: true, notes: 'private' });
  await person(son, 'Mohan Verma', { birth_year: 1985, deceased: false, sequence: 1, gender: 'M', death_year_hidden: true });
  await person(daughter, 'Sita Verma', { gender: 'F', spouse_gender: '', sequence: 2 });

  const links = [[root, focal], [focal, son], [focal, daughter]].map(([parent_id, child_id]) => ({
    id: randomUUID(), tree_id: treeId, parent_id, child_id,
  }));
  for (const l of links) await insert(pool, 'relationship', l);

  const change = (row) => insert(pool, 'change_request', { id: randomUUID(), ...row });
  const sonSnapshot = { id: son, name_en: 'Mohan Verma', birth_year: 1985, deceased: true };
  // Approved from the queue: the legacy app never stored the new person's ID.
  const approvedCreate = await change({
    tree_id: treeId, op_type: 'create', entity: 'person', target_id: null, payload: { name_en: 'Mohan Verma' },
    after_snapshot: { person: sonSnapshot, relationship: links[1] }, status: 'applied',
    resolved_by: admin, client_token: randomUUID(), submitter_note: 'my uncle', submitted_at: at(3), resolved_at: at(4),
  });
  const revertedCreate = await change({
    tree_id: treeId, op_type: 'delete', entity: 'person', target_id: null,
    before_snapshot: { person: { id: randomUUID(), name_en: 'Test' } }, status: 'applied',
    resolved_by: second, submitted_at: at(5), resolved_at: at(5),
  });
  const update = await change({
    tree_id: treeId, op_type: 'update', entity: 'person', target_id: daughter, payload: { name_en: 'Sita Verma' },
    before_snapshot: { id: daughter, name_en: 'Seeta Verma' }, after_snapshot: { id: daughter, name_en: 'Sita Verma' },
    status: 'applied', resolved_by: admin, submitted_at: at(6), resolved_at: at(6),
  });
  // Queued edits never stored a tree ID.
  const pending = await change({
    tree_id: null, op_type: 'update', entity: 'person', target_id: daughter, payload: { spouse_en: 'Rakesh' },
    status: 'pending', client_token: randomUUID(), submitted_at: at(7),
  });
  return {
    treeId, root, focal, son, daughter, admin, second, links,
    approvedCreate, revertedCreate, update, pending,
  };
}

const run = (overrides = {}, extra = {}) => importLegacyTree({
  source, target, options: { ...OPTIONS, ...overrides }, ...extra,
});

async function expectNothingImported() {
  for (const table of ['tree', 'person', 'relationship', 'change_request', 'village_admin']) {
    expect(await rowsOf(target, table)).toEqual([]);
  }
}

beforeEach(async () => {
  source = createPool();
  target = createPool();
  await source.query(LEGACY_DDL);
  await runMigrations(target);
  target.log.length = 0;
  ids = await seedLegacy(source);
});

describe('Phase E4: import parity', () => {
  test('keeps every person and link with the same ID and values', async () => {
    const report = await run();
    expect(report.applied).toBe(true);
    expect(report.counts).toEqual({ person: 4, relationship: 3, change_request: 4, admin_user: 2 });

    const legacy = await rowsOf(source, 'person');
    const imported = await rowsOf(target, 'person');
    expect(imported.map((p) => p.id).sort()).toEqual(legacy.map((p) => p.id).sort());
    expect(byId(imported, ids.root)).toMatchObject({
      name_en: 'Devnarayan Verma', name_hi: 'देवनारायण', birth_year: 1850, death_year: 1911, deceased: true, x_pos: 1.5,
    });
    expect(byId(imported, ids.focal)).toMatchObject({ spouse_en: 'Kamla', spouse_gender: 'F', spouse_deceased: true, notes: 'private' });

    const links = await rowsOf(target, 'relationship');
    for (const l of ids.links) expect(byId(links, l.id)).toEqual(l);
  });

  test('fills values the legacy schema left empty with the defaults it displayed', async () => {
    await run();
    const people = await rowsOf(target, 'person');
    expect(byId(people, ids.focal).gender).toBe('M');
    expect(byId(people, ids.daughter)).toMatchObject({ deceased: false, spouse_deceased: false, spouse_gender: null });
  });

  test('sets village title, visibility, focal person and era caption', async () => {
    await run();
    const [tree] = await rowsOf(target, 'tree');
    expect(tree).toMatchObject({
      id: ids.treeId, slug: 'suryapur', title_en: 'Suryapur Lineage', title_hi: 'वंशावली',
      focal_person_id: ids.focal, ancestor_strip_enabled: true, ancestor_era_caption: '1850 – 1930',
      moderation_enabled: true, show_years_deceased: true, show_birth_year_living: false,
    });
    expect(await rowsOf(target, 'tree_passcode')).toEqual([
      expect.objectContaining({ tree_id: ids.treeId, passcode_hash: null, require_for_view: false, require_for_edit: false }),
    ]);
    const { chain } = walkChain(await rowsOf(target, 'person'), await rowsOf(target, 'relationship'), { focalPersonId: ids.focal });
    expect(chain).toEqual([ids.root]);
  });

  test('keeps history rows, notes, tokens, times and who resolved them', async () => {
    await run();
    const legacy = await rowsOf(source, 'change_request');
    const imported = await rowsOf(target, 'change_request');
    expect(imported).toHaveLength(legacy.length);
    for (const row of legacy) {
      const { tree_id, target_id, ...rest } = row;
      expect(byId(imported, row.id)).toMatchObject({ ...rest, tree_id: ids.treeId });
    }
  });

  test('imports more rows than fit in one batch', async () => {
    for (let i = 0; i < 230; i += 1) {
      await insert(source, 'person', { id: randomUUID(), tree_id: ids.treeId, name_en: `Person ${i}` });
    }
    expect((await run()).counts.person).toBe(234);
    expect(await rowsOf(target, 'person')).toHaveLength(234);
  });
});

describe('Phase E4: history repair', () => {
  test('fills missing person IDs so a living person\'s birth year stays hidden', async () => {
    const report = await run();
    expect(report.repaired).toEqual({ target_id: 2, tree_id: 1 });
    const history = await rowsOf(target, 'change_request');
    const row = byId(history, ids.approvedCreate.id);
    expect(row.target_id).toBe(ids.son);
    expect(byId(history, ids.revertedCreate.id).target_id).toBe(ids.revertedCreate.before_snapshot.person.id);

    const livePerson = byId(await rowsOf(target, 'person'), row.target_id);
    const shown = redactPublicHistoryEntry(row, { livePerson, showYearsDeceased: true });
    expect(shown.after.person.name_en).toBe('Mohan Verma');
    expect(shown.after.person).not.toHaveProperty('birth_year');
  });

  test('stops when applied person history has no recoverable person ID', async () => {
    await insert(source, 'change_request', {
      id: randomUUID(), tree_id: ids.treeId, op_type: 'create', entity: 'person',
      after_snapshot: { person: { name_en: 'Unknown', birth_year: 1990 } }, status: 'applied',
    });
    await expect(run()).rejects.toThrow(/no person ID/);
    await expectNothingImported();
  });

  test('imported changes can be approved and reverted in the new app', async () => {
    await run();
    const client = await target.connect();
    await approveChangeRequest(client, { treeId: ids.treeId, changeId: ids.pending.id, adminId: ids.admin });
    await revertChangeRequest(client, { treeId: ids.treeId, changeId: ids.update.id, adminId: ids.admin });
    client.release();
    expect(byId(await rowsOf(target, 'person'), ids.daughter)).toMatchObject({ spouse_en: 'Rakesh', name_en: 'Seeta Verma' });
  });
});

describe('Phase E4: admin accounts', () => {
  test('become admins of this village only, keeping their IDs', async () => {
    const report = await run();
    const admins = await rowsOf(target, 'admin_user');
    expect(admins.map((a) => [a.id, a.username, a.role]).sort()).toEqual([
      [ids.admin, 'asha', 'village_admin'], [ids.second, 'vikram', 'village_admin'],
    ].sort());
    expect((await rowsOf(target, 'village_admin')).map((v) => [v.tree_id, v.admin_user_id]).sort())
      .toEqual([[ids.treeId, ids.admin], [ids.treeId, ids.second]].sort());
    expect(report.adminsWithoutPassword.sort()).toEqual(['asha', 'vikram']);
  });

  test('sign in with a new password only when one is supplied', async () => {
    const report = await run({}, { adminPasswords: { asha: 'new-password-1' } });
    const admins = await rowsOf(target, 'admin_user');
    expect(await verifyPassword('new-password-1', byId(admins, ids.admin).password_hash)).toBe(true);
    expect(byId(admins, ids.second).password_hash).toBe(LEGACY_HASH);
    expect(report.adminsWithoutPassword).toEqual(['vikram']);
  });

  test('rejects weak passwords and passwords for unknown accounts', async () => {
    await expect(run({}, { adminPasswords: { asha: 'short' } })).rejects.toThrow(/asha/);
    await expect(run({}, { adminPasswords: { nobody: 'new-password-1' } })).rejects.toThrow(/nobody/);
    await expectNothingImported();
  });

  test('a username already in use stops the import unless linking is requested', async () => {
    const existing = randomUUID();
    const password_hash = await hashPassword('super-password-1');
    await insert(target, 'admin_user', { id: existing, username: 'asha', password_hash, role: 'super_admin' });
    await expect(run()).rejects.toThrow(/--link-existing-admins/);
    await expectNothingImported();

    const report = await run({ linkExistingAdmins: true });
    expect(report.adminsLinked).toEqual(['asha']);
    expect(byId(await rowsOf(target, 'admin_user'), existing)).toMatchObject({ role: 'super_admin', password_hash });
    expect(byId(await rowsOf(target, 'change_request'), ids.approvedCreate.id).resolved_by).toBe(existing);
  });
});

describe('Phase E4: safety', () => {
  test('a dry run does all the work, then rolls back', async () => {
    const report = await run({ apply: false });
    expect(report).toMatchObject({ applied: false, counts: { person: 4 } });
    expect(target.log).toContain('ROLLBACK');
    expect(target.log).not.toContain('COMMIT');
    await expectNothingImported();
  });

  test('never writes to the legacy database', async () => {
    await run();
    expect(source.log.filter((sql) => !/^(BEGIN|SELECT|ROLLBACK)/i.test(sql))).toEqual([]);
  });

  test('a parent/child loop stops the import', async () => {
    await insert(source, 'relationship', { id: randomUUID(), tree_id: ids.treeId, parent_id: ids.son, child_id: ids.root });
    await expect(run()).rejects.toThrow(/loop/);
    await expectNothingImported();
  });

  test('an existing village is never overwritten', async () => {
    await run();
    const before = await rowsOf(target, 'person');
    await expect(run()).rejects.toThrow(/already exists/);
    expect(await rowsOf(target, 'person')).toEqual(before);
  });

  test('the focal name must match exactly one person', async () => {
    await expect(run({ focalName: 'Nobody' })).rejects.toThrow(/No person/);
    await expect(run({ focalName: 'Verma' })).rejects.toThrow(/matches 4 people/);
    expect((await run({ focalName: 'harinarayan' })).focalPersonId).toBe(ids.focal);
  });

  test('more than one legacy tree stops the import', async () => {
    await insert(source, 'tree', { id: randomUUID(), title_en: 'Other' });
    await expect(run()).rejects.toThrow(/exactly one tree/);
  });

  test('errors never contain personal names', async () => {
    const error = await run({ focalName: 'Verma' }).catch((e) => e);
    expect(error.message).not.toMatch(/Mohan|Sita|Devnarayan/);
  });
});

describe('Phase E4: options and loop check', () => {
  test('is a dry run unless --apply is given', () => {
    const args = ['--slug', 'Suryapur', '--focal-name', 'Harinarayan', '--era-caption', '1850 – 1930'];
    expect(parseOptions(args)).toEqual({
      slug: 'suryapur', focalName: 'Harinarayan', eraCaption: '1850 – 1930', linkExistingAdmins: false, apply: false,
    });
    expect(parseOptions([...args, '--apply', '--link-existing-admins'])).toMatchObject({ apply: true, linkExistingAdmins: true });
  });

  test('rejects reserved slugs, missing focal names and unknown flags', () => {
    expect(() => parseOptions(['--slug', 'mock', '--focal-name', 'A'])).toThrow(/slug/);
    expect(() => parseOptions(['--slug', 'suryapur'])).toThrow(/--focal-name/);
    expect(() => parseOptions(['--slug', 'suryapur', '--focal-name', 'A', '--aply'])).toThrow(/aply/);
  });

  test('finds self links and long loops, and allows shared descendants', () => {
    const edge = (parent_id, child_id) => ({ parent_id, child_id });
    expect(findLoop([edge('a', 'b'), edge('b', 'c'), edge('a', 'c')])).toBeNull();
    expect(findLoop([edge('a', 'a')])).toBe('a');
    expect(findLoop([edge('x', 'a'), edge('a', 'b'), edge('b', 'c'), edge('c', 'a')])).toBe('a');
  });
});
