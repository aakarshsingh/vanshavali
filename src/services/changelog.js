const pool = require('../db/client');
const {
  ALWAYS_PRIVATE,
  PUBLIC_PERSON_FIELDS,
  serializePerson,
} = require('../serializers/person');
const {
  TREE_DIFF_ALLOWLIST,
  SETTINGS_DIFF_ALLOWLIST,
  pickSettingsAuditFields,
} = require('../serializers/tree');

const PUBLIC_PERSON_FIELD_SET = new Set(PUBLIC_PERSON_FIELDS);
const ANCESTOR_AUDIT_FIELDS = ['id', 'name_en', 'name_hi', 'birth_year', 'death_year', 'deceased'];

// JSONB columns must be serialized explicitly so node-pg stores JSON rather
// than a Postgres array literal or "[object Object]".
function toJson(value) {
  return value === undefined || value === null ? null : JSON.stringify(value);
}

async function recordPending(db, { tree_id, op_type, entity, target_id, payload, client_token, submitter_note }) {
  const conn = db || pool;
  if (!tree_id) throw new Error('tree_id is required for change_request');
  const { rows } = await conn.query(
    `INSERT INTO change_request
       (tree_id, op_type, entity, target_id, payload, client_token, submitter_note, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
     RETURNING *`,
    [tree_id, op_type, entity, target_id || null, toJson(payload), client_token || null, submitter_note || null]
  );
  return rows[0];
}

async function recordApplied(
  db,
  { tree_id, op_type, entity, target_id, payload, before_snapshot, after_snapshot, resolved_by, status }
) {
  const conn = db || pool;
  if (!tree_id) throw new Error('tree_id is required for change_request');
  const { rows } = await conn.query(
    `INSERT INTO change_request
       (tree_id, op_type, entity, target_id, payload, before_snapshot, after_snapshot, status, resolved_by, resolved_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     RETURNING *`,
    [
      tree_id,
      op_type,
      entity,
      target_id || null,
      toJson(payload),
      toJson(before_snapshot),
      toJson(after_snapshot),
      status || 'applied',
      resolved_by || null,
    ]
  );
  return rows[0];
}

function sanitizeAncestorList(chain) {
  return (Array.isArray(chain) ? chain : []).map((item) => {
    const clean = {};
    for (const field of ANCESTOR_AUDIT_FIELDS) {
      if (item && item[field] !== undefined) clean[field] = item[field];
    }
    return clean;
  });
}

async function recordLineageAudit(db, { tree_id, before_chain, after_chain, resolved_by }) {
  return recordApplied(db, {
    tree_id,
    op_type: 'update',
    entity: 'lineage',
    target_id: tree_id,
    payload: { count: Array.isArray(after_chain) ? after_chain.length : 0 },
    before_snapshot: { ancestors: sanitizeAncestorList(before_chain) },
    after_snapshot: { ancestors: sanitizeAncestorList(after_chain) },
    resolved_by,
  });
}

async function recordSettingsAudit(db, { tree_id, before_settings, after_settings, resolved_by }) {
  const beforeClean = pickSettingsAuditFields(before_settings);
  const afterClean = pickSettingsAuditFields(after_settings);
  return recordApplied(db, {
    tree_id,
    op_type: 'update',
    entity: 'settings',
    target_id: tree_id,
    payload: afterClean,
    before_snapshot: beforeClean,
    after_snapshot: afterClean,
    resolved_by,
  });
}

function summarize(before, after, { allowlist } = {}) {
  if (!before && after) return { type: 'create', after };
  if (before && !after) return { type: 'delete', before };
  const changed = {};
  const keys = allowlist
    ? allowlist
    : Array.from(new Set([...Object.keys(before || {}), ...Object.keys(after || {})]));
  for (const key of keys) {
    const prev = before ? before[key] : undefined;
    const next = after ? after[key] : undefined;
    if (prev !== next) changed[key] = { from: prev, to: next };
  }
  return { type: 'update', changed };
}

function identityOf(person) {
  return {
    name_en: (person && person.name_en) || null,
    name_hi: (person && person.name_hi) || null,
  };
}

// Conservative life-status determination for historical public redaction:
// if the live person row is currently living, treat as living even when a
// historical snapshot mistakenly marked them deceased. If deleted (no live row),
// treat as living whenever either snapshot recorded living.
function isEffectivelyDeceased(livePerson, before, after, field) {
  if (livePerson && livePerson[field] !== undefined) {
    return livePerson[field] === true;
  }
  const snapshots = [before, after].filter((s) => s && typeof s === 'object' && s[field] !== undefined);
  if (snapshots.length === 0) return false;
  return snapshots.every((s) => s[field] === true);
}

function hiddenYearKeysForStatus(personDeceased, spouseDeceased, { showYearsDeceased, showBirthYearLiving }) {
  const hidden = [];
  if (personDeceased) {
    if (!showYearsDeceased) hidden.push('birth_year', 'death_year');
  } else {
    if (!showBirthYearLiving) hidden.push('birth_year');
    hidden.push('death_year');
  }
  if (spouseDeceased) {
    if (!showYearsDeceased) hidden.push('spouse_birth_year', 'spouse_death_year');
  } else {
    if (!showBirthYearLiving) hidden.push('spouse_birth_year');
    hidden.push('spouse_death_year');
  }
  return hidden;
}

function redactSnapshotPerson(person, livePerson, yearOpts) {
  const pub = serializePerson(person, { isAdmin: false, ...yearOpts });
  const personDeceased = isEffectivelyDeceased(livePerson, person, null, 'deceased');
  const spouseDeceased = isEffectivelyDeceased(livePerson, person, null, 'spouse_deceased');
  for (const key of hiddenYearKeysForStatus(personDeceased, spouseDeceased, yearOpts)) {
    delete pub[key];
  }
  return pub;
}

// Public history redaction: enforces live-status year privacy for person rows
// and strict field allowlists for tree/settings rows so passcode or private
// fields can never leak into `/changes/applied`.
function redactPublicHistoryEntry(
  row,
  { livePerson = null, livePersons = null, showYearsDeceased = false, showBirthYearLiving = false } = {}
) {
  const before = row.before_snapshot;
  const after = row.after_snapshot;
  const yearOpts = { showYearsDeceased, showBirthYearLiving };

  if (row.entity === 'tree') {
    return summarize(before, after, { allowlist: TREE_DIFF_ALLOWLIST });
  }
  if (row.entity === 'settings') {
    return summarize(before, after, { allowlist: SETTINGS_DIFF_ALLOWLIST });
  }
  if (row.entity === 'lineage') {
    const redactChain = (snap) => ((snap && snap.ancestors) || []).map((a) => redactSnapshotPerson(a, livePersons && livePersons.get(a.id), yearOpts));
    return {
      type: 'update',
      before: { ancestors: redactChain(before) },
      after: { ancestors: redactChain(after) },
    };
  }
  if (row.entity !== 'person') {
    return summarize(before, after);
  }

  const summary = summarize(before, after);
  if (summary.type === 'create') {
    const person = (after && after.person) || after || {};
    const pub = redactSnapshotPerson(person, livePerson, yearOpts);
    return { type: 'create', after: { person: pub }, identity: identityOf(pub) };
  }
  if (summary.type === 'delete') {
    const person = (before && before.person) || before || {};
    const pub = redactSnapshotPerson(person, livePerson, yearOpts);
    return { type: 'delete', before: { person: pub }, identity: identityOf(pub) };
  }

  const personDeceased = isEffectivelyDeceased(livePerson, before, after, 'deceased');
  const spouseDeceased = isEffectivelyDeceased(livePerson, before, after, 'spouse_deceased');
  const hidden = new Set([
    ...ALWAYS_PRIVATE,
    ...hiddenYearKeysForStatus(personDeceased, spouseDeceased, yearOpts),
  ]);
  const changed = {};
  for (const [key, diff] of Object.entries(summary.changed || {})) {
    if (!PUBLIC_PERSON_FIELD_SET.has(key) || hidden.has(key)) continue;
    changed[key] = diff;
  }
  const ref = livePerson || after || before || {};
  return { type: 'update', changed, identity: identityOf(ref) };
}

module.exports = {
  recordPending,
  recordApplied,
  recordLineageAudit,
  recordSettingsAudit,
  summarize,
  redactPublicHistoryEntry,
};
