// Explicit allowlists for tree serialization and audit diffs.
// Guarantees tree_passcode fields (such as passcode_hash) can never leak
// through public tree payloads, admin settings responses, or history diffs.

const PUBLIC_TREE_FIELDS = Object.freeze([
  'id',
  'slug',
  'title_en',
  'title_hi',
  'focal_person_id',
  'ancestor_strip_enabled',
  'ancestor_era_caption',
  'moderation_enabled',
  'show_years_deceased',
  'show_birth_year_living',
]);

const ADMIN_TREE_FIELDS = Object.freeze([
  ...PUBLIC_TREE_FIELDS,
  'created_at',
  'updated_at',
]);

const TREE_DIFF_ALLOWLIST = Object.freeze([
  'title_en',
  'title_hi',
  'focal_person_id',
  'ancestor_strip_enabled',
  'ancestor_era_caption',
]);

const SETTINGS_DIFF_ALLOWLIST = Object.freeze([
  'moderation_enabled',
  'show_years_deceased',
  'show_birth_year_living',
  ...TREE_DIFF_ALLOWLIST,
]);

const BOOLEAN_TREE_FIELDS = new Set([
  'ancestor_strip_enabled',
  'moderation_enabled',
  'show_years_deceased',
  'show_birth_year_living',
]);

function serializeTree(row, { isAdmin = false } = {}) {
  if (!row) return null;
  const fields = isAdmin ? ADMIN_TREE_FIELDS : PUBLIC_TREE_FIELDS;
  const out = {};
  for (const field of fields) {
    if (row[field] !== undefined) {
      out[field] = BOOLEAN_TREE_FIELDS.has(field) ? row[field] === true : row[field];
    }
  }
  return out;
}

function pickSettingsAuditFields(row) {
  if (!row || typeof row !== 'object') return {};
  const out = {};
  for (const field of SETTINGS_DIFF_ALLOWLIST) {
    if (row[field] !== undefined) {
      out[field] = BOOLEAN_TREE_FIELDS.has(field) ? row[field] === true : row[field];
    }
  }
  return out;
}

module.exports = {
  PUBLIC_TREE_FIELDS,
  ADMIN_TREE_FIELDS,
  TREE_DIFF_ALLOWLIST,
  SETTINGS_DIFF_ALLOWLIST,
  serializeTree,
  pickSettingsAuditFields,
};
