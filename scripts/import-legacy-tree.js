// One-time import of a legacy single-tree database into one new village.
//
//   LEGACY_DATABASE_URL=... TARGET_DATABASE_URL=... \
//   node scripts/import-legacy-tree.js --slug <slug> --focal-name "<name>" [--era-caption "<text>"]
//
// This is a dry run: everything is written and checked in one transaction, then
// rolled back. Add --apply to keep the result. The legacy database is only read.
// Output holds counts, IDs and admin usernames, never family names.
require('dotenv').config({ quiet: true });
const { parseArgs, isDeepStrictEqual } = require('util');
const { hashPassword } = require('../src/auth/credentials');
const { slugSchema, passwordSchema, villageCreateSchema, formatZodError } = require('../src/validation/schemas');

const BATCH_SIZE = 100;
const TIMESTAMPTZ_OID = 1184;
const HISTORY_STATUSES = new Set(['applied', 'reverted']);

const COLUMNS = Object.freeze({
  tree: [
    'id', 'slug', 'title_en', 'title_hi', 'ancestor_strip_enabled', 'ancestor_era_caption',
    'moderation_enabled', 'show_years_deceased', 'show_birth_year_living', 'created_at', 'updated_at',
  ],
  person: [
    'id', 'tree_id', 'name_en', 'name_hi', 'birth_year', 'death_year', 'spouse_en', 'spouse_hi',
    'spouse_birth_year', 'spouse_death_year', 'spouse_gender', 'gender', 'deceased', 'spouse_deceased',
    'sequence', 'notes', 'x_pos', 'y_pos',
  ],
  relationship: ['id', 'tree_id', 'parent_id', 'child_id'],
  admin_user: ['id', 'username', 'password_hash', 'role', 'created_at'],
  village_admin: ['tree_id', 'admin_user_id'],
  change_request: [
    'id', 'tree_id', 'op_type', 'entity', 'target_id', 'payload', 'before_snapshot', 'after_snapshot',
    'status', 'submitter_note', 'client_token', 'resolved_by', 'submitted_at', 'resolved_at',
  ],
});
const JSON_COLUMNS = new Set(['payload', 'before_snapshot', 'after_snapshot']);
const TIME_COLUMNS = new Set(['created_at', 'updated_at', 'submitted_at', 'resolved_at']);

function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      slug: { type: 'string' },
      'focal-name': { type: 'string' },
      'era-caption': { type: 'string' },
      'link-existing-admins': { type: 'boolean', default: false },
      apply: { type: 'boolean', default: false },
    },
  });
  const slug = slugSchema.safeParse(values.slug);
  if (!slug.success) throw new Error(`Invalid --slug: ${formatZodError(slug.error)}`);
  const focalName = (values['focal-name'] || '').trim();
  if (!focalName) throw new Error('--focal-name is required');
  return {
    slug: slug.data,
    focalName,
    eraCaption: (values['era-caption'] || '').trim() || null,
    linkExistingAdmins: values['link-existing-admins'],
    apply: values.apply,
  };
}

// Returns the ID of a person who is their own ancestor, or null.
function findLoop(relationships) {
  const childrenOf = new Map();
  for (const { parent_id, child_id } of relationships) {
    if (!childrenOf.has(parent_id)) childrenOf.set(parent_id, []);
    childrenOf.get(parent_id).push(child_id);
  }
  const finished = new Set();
  for (const start of childrenOf.keys()) {
    if (finished.has(start)) continue;
    const path = new Set([start]);
    const stack = [{ id: start, next: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const child = (childrenOf.get(top.id) || [])[top.next];
      top.next += 1;
      if (child === undefined) {
        path.delete(top.id);
        finished.add(top.id);
        stack.pop();
      } else if (path.has(child)) {
        return child;
      } else if (!finished.has(child)) {
        path.add(child);
        stack.push({ id: child, next: 0 });
      }
    }
  }
  return null;
}

// An exact name wins; otherwise a partial match, as the legacy app did.
function findFocalPerson(persons, focalName) {
  const wanted = focalName.toLowerCase();
  const nameOf = (p) => p.name_en.trim().toLowerCase();
  const exact = persons.filter((p) => nameOf(p) === wanted);
  const matches = exact.length > 0 ? exact : persons.filter((p) => nameOf(p).includes(wanted));
  if (matches.length === 0) throw new Error('No person matches --focal-name');
  if (matches.length > 1) {
    throw new Error(`--focal-name matches ${matches.length} people: ${matches.map((p) => p.id).join(', ')}`);
  }
  return matches[0].id;
}

// Reads everything from one consistent, read-only snapshot.
async function readLegacy(source) {
  const client = await source.connect();
  try {
    await client.query(source.isMockPool ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const data = {};
    for (const table of ['tree', 'person', 'relationship', 'admin_user', 'change_request']) {
      data[table] = (await client.query(`SELECT * FROM ${table}`)).rows;
    }
    return data;
  } finally {
    try { await client.query('ROLLBACK'); } catch { /* the connection is already gone */ }
    client.release();
  }
}

function toPerson(row, treeId) {
  return {
    ...row,
    tree_id: treeId,
    gender: row.gender || 'M',
    spouse_gender: row.spouse_gender || null,
    deceased: row.deceased === true,
    spouse_deceased: row.spouse_deceased === true,
    x_pos: row.x_pos ?? 0,
    y_pos: row.y_pos ?? 0,
  };
}

function snapshotId(row) {
  for (const snapshot of [row.after_snapshot, row.before_snapshot]) {
    if (!snapshot) continue;
    const record = snapshot[row.entity] || snapshot;
    if (record.id) return record.id;
  }
  return null;
}

// The legacy app left target_id empty on approved additions and tree_id empty on
// queued edits. Year redaction looks people up by target_id, so without it a
// living person's years could show in public history.
function toChange(row, treeId, adminIds) {
  const target_id = row.target_id || snapshotId(row);
  if (row.entity === 'person' && !target_id && HISTORY_STATUSES.has(row.status)) {
    throw new Error(`History row ${row.id} has no person ID and none can be recovered`);
  }
  return {
    ...row,
    tree_id: treeId,
    target_id,
    resolved_by: row.resolved_by ? adminIds.get(row.resolved_by) : null,
  };
}

async function planAdmins(client, legacyAdmins, { linkExistingAdmins, adminPasswords }) {
  const known = new Set(legacyAdmins.map((a) => a.username));
  for (const [username, password] of Object.entries(adminPasswords)) {
    if (!known.has(username)) throw new Error(`Password supplied for unknown admin "${username}"`);
    const parsed = passwordSchema.safeParse(password);
    if (!parsed.success) throw new Error(`Invalid password for admin "${username}": ${formatZodError(parsed.error)}`);
  }

  const { rows } = await client.query('SELECT id, username FROM admin_user');
  const existing = new Map(rows.map((r) => [r.username, r.id]));
  const plan = { create: [], ids: new Map(), linked: [], withoutPassword: [] };
  for (const admin of legacyAdmins) {
    const existingId = existing.get(admin.username);
    if (existingId) {
      if (!linkExistingAdmins) {
        throw new Error(`Admin "${admin.username}" already exists. Use --link-existing-admins if it is the same person`);
      }
      if (adminPasswords[admin.username] !== undefined) {
        throw new Error(`Admin "${admin.username}" already exists and keeps its current password`);
      }
      plan.ids.set(admin.id, existingId);
      plan.linked.push(admin.username);
      continue;
    }
    const password = adminPasswords[admin.username];
    // The app only accepts scrypt, so a legacy hash is kept but cannot sign in.
    if (password === undefined) plan.withoutPassword.push(admin.username);
    plan.ids.set(admin.id, admin.id);
    plan.create.push({
      ...admin,
      role: 'village_admin',
      password_hash: password === undefined ? admin.password_hash : await hashPassword(password),
    });
  }
  return plan;
}

function toParam(column, value) {
  if (value === undefined || value === null) return null;
  return JSON_COLUMNS.has(column) ? JSON.stringify(value) : value;
}

async function insertRows(client, table, rows) {
  // Columns that are null in every row are left out so the schema default applies.
  const columns = COLUMNS[table].filter((c) => rows.some((r) => r[c] !== undefined && r[c] !== null));
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const params = [];
    const tuples = rows.slice(i, i + BATCH_SIZE).map((row) => (
      `(${columns.map((c) => `$${params.push(toParam(c, row[c]))}`).join(', ')})`
    ));
    await client.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ${tuples.join(', ')}`, params);
  }
}

function comparable(table, row) {
  return Object.fromEntries(COLUMNS[table].map((c) => {
    const value = row[c] ?? null;
    return [c, value !== null && TIME_COLUMNS.has(c) ? new Date(value).getTime() : value];
  }));
}

// Re-reads the village and compares every value before anything is committed.
async function verifyRows(client, table, expected, treeId) {
  const { rows } = await client.query(`SELECT * FROM ${table} WHERE tree_id = $1`, [treeId]);
  if (rows.length !== expected.length) {
    throw new Error(`Check failed: ${table} has ${rows.length} rows, expected ${expected.length}`);
  }
  const actual = new Map(rows.map((r) => [r.id, r]));
  for (const row of expected) {
    const found = actual.get(row.id);
    if (!found || !isDeepStrictEqual(comparable(table, found), comparable(table, row))) {
      throw new Error(`Check failed: ${table} ${row.id} differs from the legacy row`);
    }
  }
  return rows.length;
}

async function writeVillage(client, legacy, options, adminPasswords) {
  const [legacyTree] = legacy.tree;
  const taken = await client.query('SELECT id FROM tree WHERE slug = $1 OR id = $2', [options.slug, legacyTree.id]);
  if (taken.rows.length > 0) throw new Error(`Village "${options.slug}" already exists or was already imported`);

  const treeId = legacyTree.id;
  const focalPersonId = findFocalPerson(legacy.person, options.focalName);
  const admins = await planAdmins(client, legacy.admin_user, { ...options, adminPasswords });
  const persons = legacy.person.map((p) => toPerson(p, treeId));
  const changes = legacy.change_request.map((c) => toChange(c, treeId, admins.ids));

  const now = new Date();
  await insertRows(client, 'tree', [{
    ...legacyTree,
    slug: options.slug,
    ancestor_strip_enabled: true,
    ancestor_era_caption: options.eraCaption,
    created_at: legacyTree.created_at || now,
    updated_at: legacyTree.updated_at || now,
  }]);
  await client.query('INSERT INTO tree_passcode (tree_id) VALUES ($1)', [treeId]);
  await insertRows(client, 'person', persons);
  await client.query('UPDATE tree SET focal_person_id = $1 WHERE id = $2', [focalPersonId, treeId]);
  await insertRows(client, 'relationship', legacy.relationship);
  await insertRows(client, 'admin_user', admins.create.map((a) => ({ ...a, created_at: a.created_at || now })));
  await insertRows(client, 'village_admin', [...admins.ids.values()].map((id) => ({ tree_id: treeId, admin_user_id: id })));
  const dated = changes.map((c) => ({ ...c, submitted_at: c.submitted_at || c.resolved_at || now }));
  await insertRows(client, 'change_request', dated);

  return {
    slug: options.slug,
    treeId,
    focalPersonId,
    counts: {
      person: await verifyRows(client, 'person', persons, treeId),
      relationship: await verifyRows(client, 'relationship', legacy.relationship, treeId),
      change_request: await verifyRows(client, 'change_request', dated, treeId),
      admin_user: admins.ids.size,
    },
    repaired: {
      target_id: changes.filter((c, i) => c.target_id && !legacy.change_request[i].target_id).length,
      tree_id: legacy.change_request.filter((c) => !c.tree_id).length,
    },
    adminsLinked: admins.linked,
    adminsWithoutPassword: admins.withoutPassword,
  };
}

function checkLegacy(legacy, options) {
  if (legacy.tree.length !== 1) throw new Error(`Expected exactly one tree in the legacy database, found ${legacy.tree.length}`);
  const [tree] = legacy.tree;
  const village = villageCreateSchema.safeParse({
    slug: options.slug, title_en: tree.title_en, title_hi: tree.title_hi, ancestor_era_caption: options.eraCaption,
  });
  if (!village.success) throw new Error(`Invalid village: ${formatZodError(village.error)}`);
  const strayRow = [...legacy.person, ...legacy.relationship, ...legacy.change_request]
    .find((r) => r.tree_id && r.tree_id !== tree.id);
  if (strayRow) throw new Error(`Row ${strayRow.id} belongs to a different tree`);
  const loop = findLoop(legacy.relationship);
  if (loop) throw new Error(`Parent/child loop found at person ${loop}. Fix it in the legacy app first`);
}

async function importLegacyTree({ source, target, options, adminPasswords = {} }) {
  const legacy = await readLegacy(source);
  checkLegacy(legacy, options);

  const client = await target.connect();
  try {
    await client.query('BEGIN');
    const report = await writeVillage(client, legacy, options, adminPasswords);
    await client.query(options.apply ? 'COMMIT' : 'ROLLBACK');
    return { ...report, applied: options.apply };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* keep the original error */ }
    throw err;
  } finally {
    client.release();
  }
}

function parseAdminPasswords(raw) {
  if (!raw) return {};
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { /* reported below without echoing the value */ }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('IMPORT_ADMIN_PASSWORDS must be a JSON object of username to password');
  }
  return parsed;
}

function createPool(connectionString) {
  const { Pool, types } = require('pg');
  return new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10000,
    statement_timeout: 60000,
    // Dates drop microseconds, so timestamps are copied as text.
    types: {
      getTypeParser: (oid, format) => (oid === TIMESTAMPTZ_OID ? (v) => v : types.getTypeParser(oid, format)),
    },
  });
}

async function main() {
  const pools = [];
  try {
    const options = parseOptions(process.argv.slice(2));
    const { LEGACY_DATABASE_URL: from, TARGET_DATABASE_URL: to, IMPORT_ADMIN_PASSWORDS: passwords } = process.env;
    if (!from || !to) throw new Error('LEGACY_DATABASE_URL and TARGET_DATABASE_URL are required');
    if (from === to) throw new Error('LEGACY_DATABASE_URL and TARGET_DATABASE_URL must be different databases');
    const adminPasswords = parseAdminPasswords(passwords);
    pools.push(createPool(from), createPool(to));
    const report = await importLegacyTree({ source: pools[0], target: pools[1], options, adminPasswords });
    console.log(JSON.stringify(report, null, 2));
    console.log(report.applied ? 'Import committed.' : 'Dry run: everything was rolled back. Add --apply to keep it.');
  } catch (err) {
    console.error('Import failed:', err.message);
    process.exitCode = 1;
  } finally {
    await Promise.all(pools.map((p) => p.end()));
  }
}

if (require.main === module) {
  main();
}

module.exports = { importLegacyTree, parseOptions, findLoop };
